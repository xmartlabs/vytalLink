import { execFileSync, spawn } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const __filename = fileURLToPath(import.meta.url);
const projectRoot = path.join(path.dirname(__filename), '..');

// The .mcpb is a zip archive. Prefer `unzip` (common on Linux and macOS);
// fall back to `tar`, which reads zip only as bsdtar (macOS, Windows 10+).
// GNU tar cannot read zip, so Linux hosts need `unzip` installed.
function extractZip(archive, destDir) {
  try {
    execFileSync('unzip', ['-q', archive, '-d', destDir], { stdio: 'inherit' });
    return;
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }
  execFileSync('tar', ['-xf', archive, '-C', destDir], { stdio: 'inherit' });
}

// Server process spawned by the smoke test; signal handlers kill it on abort.
let activeChild = null;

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
  const cleanupScratch = () => {
    for (const dir of scratch) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  // finally blocks do not run on signals: clean scratch dirs and stop the
  // smoke-test server here. Nothing has been written to dist/ before the
  // smoke test passes, so an interrupted run leaves no partial bundle.
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      activeChild?.kill();
      cleanupScratch();
      process.exit(signal === 'SIGINT' ? 130 : 143);
    });
  }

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
    runTool('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: stagingDir });

    const stagedOutput = path.join(makeTemp('vytallink-mcpb-out-'), 'vytallink-mcp-server.mcpb');
    console.log(`Running: mcpb pack in ${stagingDir}`);
    runTool('npx', ['--yes', '@anthropic-ai/mcpb', 'pack', '.', stagedOutput], { cwd: stagingDir });

    // Verify the staged bundle in its temp location; publish only afterwards.
    console.log('Smoke-testing the bundle...');
    const unpackDir = makeTemp('vytallink-mcpb-smoke-');
    extractZip(stagedOutput, unpackDir);
    const entryPoint = JSON.parse(
      fs.readFileSync(path.join(unpackDir, 'manifest.json'), 'utf-8'),
    ).server.entry_point;
    await smokeTestBundle(unpackDir, entryPoint);

    // Publish via a temp name + rename so dist/ never holds a partial file.
    // On any earlier failure a previous dist bundle is kept untouched: it was
    // verified when it was built.
    fs.mkdirSync(distDir, { recursive: true });
    const publishTmp = `${finalMcpbFile}.tmp`;
    try {
      fs.copyFileSync(stagedOutput, publishTmp);
      fs.renameSync(publishTmp, finalMcpbFile);
    } finally {
      fs.rmSync(publishTmp, { force: true });
    }

    const sizeInMB = (fs.statSync(finalMcpbFile).size / (1024 * 1024)).toFixed(1);
    console.log('Extension packaged successfully!');
    console.log(`Output: ${finalMcpbFile}`);
    console.log(`Size: ${sizeInMB} MB`);
  } catch (error) {
    console.error('Packaging failed:', error.message);
    process.exitCode = 1;
  } finally {
    cleanupScratch();
  }
}


/**
 * Runs npm/npx. On Windows they are `.cmd` shims that need a shell; args with
 * spaces are quoted because Node does not escape them when `shell` is true.
 */
function runTool(command, args, options) {
  const isWin = process.platform === 'win32';
  const finalArgs = isWin ? args.map((a) => (/[\s]/.test(a) ? `"${a}"` : a)) : args;
  execFileSync(command, finalArgs, { ...options, stdio: 'inherit', shell: isWin });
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

  const child = spawn(process.execPath, [entryPoint], {
    cwd: dir,
    env: { ...process.env, VYTALLINK_BASE_URL: baseUrl },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  activeChild = child;
  let stdout = '';
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out after 10 s')), 10000);
      const fail = (err) => {
        clearTimeout(timer);
        reject(err);
      };
      child.on('exit', (code) => fail(new Error(`server exited early (code ${code})`)));
      // Spawn failure, or EPIPE when the server dies before reading stdin.
      child.on('error', (err) => fail(new Error(`server process error: ${err.message}`)));
      child.stdin.on('error', (err) => fail(new Error(`server stdin error: ${err.message}`)));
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
    activeChild = null;
    stub.close();
  }
}

packageExtension();
