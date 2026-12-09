# MCP Server Publishing Guide

We maintain two distribution paths for the MCP server:
- **npm package** (`@xmartlabs/vytallink-mcp-server`): public release for any client consuming the Node package.
- **Claude Desktop bundle** (`mcp-server.mcpb`): packaged artifact specifically for Claude Desktop.

Use the flow that matches your target, or run both when shipping a coordinated release.

## Shared Prerequisites
- Member of the `@xmartlabs` npm org with publish rights and 2FA enabled.
- Logged in via `npm whoami` (run `npm login` with an OTP if the session expired).
- Local environment on Node.js 18+ (matches production target) and a clean `main` branch.
- Access to a staging backend URL for a quick smoke test (set `VYTALLINK_BASE_URL`).

## npm Release Steps (general clients)
1. Sync the repo:
   ```bash
   git checkout main && git pull
   cd mcp-server
   ```
2. Install dependencies and run a lightweight smoke test (point to staging if needed):
   ```bash
   npm install
   VYTALLINK_BASE_URL=<backend-url> npm start # optional smoke test
   ```
   Stop the process after it confirms startup.
3. Decide the semantic bump (patch/minor/major) and update the version without auto-tagging:
   ```bash
   npm version <patch|minor|major> --no-git-tag-version
   ```
   Verify only `package.json` changed.
4. Inspect the npm publish payload:
   ```bash
   npm pack --dry-run
   ```
   Ensure only `vytalLink_mcp_server.js`, `README-NPM.md`, `LICENSE`, and `package.json` are included.
   For a tangible tarball you can open locally, run:
   ```bash
   npm run pack:dist
   ```
   This writes `dist/xmartlabs-vytallink-mcp-server-<version>.tgz` using the same payload.
5. Publish to npm (fails if the version already exists or you are not authenticated):
   ```bash
   npm publish --access public
   ```
   Enter the OTP when prompted.
6. Confirm availability and copy the tarball URL for release notes:
   ```bash
   npm view @xmartlabs/vytallink-mcp-server version
   ```
7. Commit, tag, and push the release metadata:
   ```bash
   git commit -am "chore(mcp-server): release v<version>"
   git tag mcp-server-v<version>
   git push origin main --tags
   ```
8. Share the release (Slack, changelog, or GitHub release) and update any documentation that references the new version.

## Claude Desktop Bundle Steps (`.mcpb`)
1. Ensure you are on the desired commit (usually after completing the npm release steps):
   ```bash
   git checkout main
   cd mcp-server
   ```
2. Build the Claude Desktop bundle:
   ```bash
   npm run mcpb:package
   ```
   The script copies the package to a temp dir, runs `npm ci --omit=dev` there (your local `node_modules` is not used or modified), packs it with `mcpb pack`, and smoke-tests the packed bundle before publishing it. The test extracts the bundle with `unzip`, or with `tar` when `unzip` is missing (only bsdtar reads zip: macOS and Windows 10+), starts the server over stdio, and requires an `initialize` result against a local stub backend. Only after it passes is the bundle copied to `dist/vytallink-mcp-server.mcpb`; on failure the script prints the server's stderr, cleans up, exits non-zero, and leaves any previous `dist` bundle untouched. Prerequisites: `node`, `npm`/`npx`, and `unzip` on `PATH` (on macOS and Windows 10+ the built-in `tar` works instead; GNU tar on Linux cannot read zip).
3. Verify the bundle contents when needed:
   ```bash
   unzip -l dist/vytallink-mcp-server.mcpb | grep -E "manifest.json|node_modules/(node-fetch|@modelcontextprotocol/sdk)/package.json"
   ```
4. Distribute the `.mcpb` file alongside release notes or through the appropriate internal channel for Claude Desktop users.

## Troubleshooting
- **401 Unauthorized**: run `npm logout`, then `npm login` with valid org credentials and OTP.
- **Version already published**: revert the version bump, choose a higher semver, and repeat step 3.
- **Missing files**: adjust the `files` array in `package.json`, rerun `npm pack --dry-run`, and publish again.
