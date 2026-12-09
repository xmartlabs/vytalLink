import { execFileSync, spawn } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const __filename = fileURLToPath(import.meta.url);
const projectRoot = path.join(path.dirname(__filename), '..');

async function packageExtension() {
  console.log('📦 Packaging vytalLink MCP extension...');
  
  const packageJsonPath = path.join(projectRoot, 'package.json');
  const manifestJsonPath = path.join(projectRoot, 'manifest.json');
  
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
  const manifestJson = JSON.parse(fs.readFileSync(manifestJsonPath, 'utf-8'));

  let manifestUpdated = false;

  const buildAuthor = () => {
    const existing = manifestJson.author;
    const author = packageJson.author;

    if (!author) {
      return existing;
    }

    if (typeof author === 'string') {
      const match = author.match(/^(.*?)\s*(<([^>]+)>)?\s*(\(([^)]+)\))?$/);
      const name = match?.[1]?.trim() || existing?.name;
      const email = match?.[3]?.trim() || existing?.email;
      const url = existing?.url || packageJson.homepage || undefined;

      return {
        ...(name ? { name } : {}),
        ...(email ? { email } : {}),
        ...(url ? { url } : {}),
      };
    }

    if (typeof author === 'object') {
      return {
        ...(author.name ? { name: author.name } : existing?.name ? { name: existing.name } : {}),
        ...(author.email ? { email: author.email } : existing?.email ? { email: existing.email } : {}),
        ...(author.url ? { url: author.url } : existing?.url ? { url: existing.url } : {}),
      };
    }

    return existing;
  };

  const syncField = (pathSegments, value) => {
    if (value === undefined) {
      return;
    }

    const currentValue = pathSegments.reduce((acc, key) => (acc ? acc[key] : undefined), manifestJson);
    const serializedCurrent = JSON.stringify(currentValue);
    const serializedNext = JSON.stringify(value);

    if (serializedCurrent === serializedNext) {
      return;
    }

    let target = manifestJson;
    for (let i = 0; i < pathSegments.length - 1; i += 1) {
      const key = pathSegments[i];
      if (typeof target[key] !== 'object' || target[key] === null) {
        target[key] = {};
      }
      target = target[key];
    }

    const leafKey = pathSegments[pathSegments.length - 1];
    target[leafKey] = value;
    manifestUpdated = true;
    console.log(`🔄 Synced manifest field ${pathSegments.join('.')} → ${serializedNext}`);
  };

  syncField(['version'], packageJson.version);
  syncField(['keywords'], packageJson.keywords);
  syncField(['homepage'], packageJson.homepage);
  syncField(['repository'], packageJson.repository);
  syncField(['documentation'], packageJson.documentation);
  syncField(['support'], packageJson.bugs?.url ?? manifestJson.support);
  syncField(['author'], buildAuthor());

  if (manifestUpdated) {
    fs.writeFileSync(manifestJsonPath, JSON.stringify(manifestJson, null, 2) + '\n');
  }
  
  const distDir = path.join(projectRoot, 'dist');
  const finalMcpbFile = path.join(distDir, 'vytallink-mcp-server.mcpb');
  const scratch = [];
  const makeTemp = (prefix) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    scratch.push(dir);
    return dir;
  };

  try {
    // Pack from a staging copy so the bundle always carries production
    // dependencies only, whatever the local node_modules looks like.
    const stagingDir = makeTemp('vytallink-mcpb-stage-');
    const skip = new Set(['node_modules', 'dist']);
    fs.cpSync(projectRoot, stagingDir, {
      recursive: true,
      filter: (src) => !skip.has(path.relative(projectRoot, src)) && !src.endsWith('.mcpb'),
    });

    console.log('Installing production dependencies in staging dir...');
    execFileSync('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], {
      cwd: stagingDir,
      stdio: 'inherit',
    });

    const stagedOutput = path.join(makeTemp('vytallink-mcpb-out-'), 'vytallink-mcp-server.mcpb');
    console.log(`Running: mcpb pack in ${stagingDir}`);
    execFileSync('npx', ['--yes', '@anthropic-ai/mcpb', 'pack', '.', stagedOutput], {
      cwd: stagingDir,
      stdio: 'inherit',
    });

    fs.mkdirSync(distDir, { recursive: true });
    fs.copyFileSync(stagedOutput, finalMcpbFile);

    console.log('Smoke-testing the bundle...');
    const unpackDir = makeTemp('vytallink-mcpb-smoke-');
    execFileSync('unzip', ['-q', finalMcpbFile, '-d', unpackDir], { stdio: 'inherit' });
    const entryPoint = JSON.parse(
      fs.readFileSync(path.join(unpackDir, 'manifest.json'), 'utf-8'),
    ).server.entry_point;
    try {
      await smokeTestBundle(unpackDir, entryPoint);
    } catch (smokeError) {
      fs.rmSync(finalMcpbFile, { force: true });
      throw smokeError;
    }

    const sizeInMB = (fs.statSync(finalMcpbFile).size / (1024 * 1024)).toFixed(1);
    console.log('Extension packaged successfully!');
    console.log(`Output: ${finalMcpbFile}`);
    console.log(`Size: ${sizeInMB} MB`);
  } catch (error) {
    console.error('Packaging failed:', error.message);
    process.exitCode = 1;
  } finally {
    for (const dir of scratch) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

/**
 * Starts the unpacked server over stdio and requires a JSON-RPC `initialize`
 * result within 10 s. The server forwards `initialize` to its backend, so a
 * local stub backend answers it; no network access is needed.
 */
async function smokeTestBundle(dir, entryPoint) {
  const stub = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'stub', version: '0' },
      }));
    });
  });
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${stub.address().port}`;

  const child = spawn('node', [entryPoint], {
    cwd: dir,
    env: { ...process.env, VYTALLINK_BASE_URL: baseUrl },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out after 10 s')), 10000);
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`server exited early (code ${code})`));
      });
      child.stdout.on('data', (d) => {
        stdout += d;
        for (const line of stdout.split('\n')) {
          try {
            const msg = JSON.parse(line);
            if (msg.id === 1 && msg.result) {
              clearTimeout(timer);
              resolve();
              return;
            }
          } catch { /* partial line */ }
        }
      });
      child.stdin.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'bundle-smoke', version: '0' },
        },
      }) + '\n');
    });
  } catch (error) {
    console.error(`Server stderr:\n${stderr}`);
    throw new Error(`bundle smoke test failed: ${error.message}`);
  } finally {
    child.removeAllListeners('exit');
    child.kill();
    stub.close();
  }
}

packageExtension();
