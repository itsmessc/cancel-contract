import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { temp } from './release-util.mjs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const npmCli = process.env.npm_execpath;
if (!npmCli || !/npm-cli\.js$/i.test(npmCli)) throw new Error('Run with npm run verify:pnpm-consumer');
function run(command, args, cwd, shell = false) {
  const r = spawnSync(command, args, { cwd, shell, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw new Error('Consumer verification command failed: ' + command + '\n' + (r.error?.message ?? r.stderr ?? ''));
  return r.stdout;
}
const scratch = temp('cancel-contract-pnpm-');
const dir = scratch.path;
try {
  run(process.execPath, [npmCli, 'run', 'build:release'], root);
  const packed = JSON.parse(run(process.execPath, [npmCli, 'pack', '--ignore-scripts', '--json', '--pack-destination', dir], root));
  if (packed.length !== 1) throw new Error('Expected one packed package');
  const tarball = join(dir, packed[0].filename).replaceAll('\\', '/');
  const app = join(dir, 'apps', 'with-ws');
  const plain = join(dir, 'apps', 'without-ws');
  mkdirSync(app, { recursive: true });
  mkdirSync(plain, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'cancel-contract-audit-workspace', private: true }));
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n");
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'audit-with-ws', private: true, type: 'module',
    dependencies: { 'cancel-contract': 'file:' + tarball, ws: '8.23.4' } }));
  writeFileSync(join(plain, 'package.json'), JSON.stringify({ name: 'audit-without-ws', private: true, type: 'module',
    dependencies: { 'cancel-contract': 'file:' + tarball } }));
  copyFileSync(join(root, 'tests', 'fixtures', 'loopback-tls.json'), join(app, 'tls.json'));
  writeFileSync(join(app, 'verify.mjs'), `
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { WebSocketServer } from 'ws';
import { assertProtocolCancellation, ContractAssertionError } from 'cancel-contract';
const fixture = JSON.parse(readFileSync(new URL('./tls.json', import.meta.url), 'utf8'));
const tls = { key: Buffer.from(fixture.key, 'base64'), cert: Buffer.from(fixture.cert, 'base64'), ca: Buffer.from(fixture.cert, 'base64') };
for (const mode of ['close', 'terminate']) {
  for (const cooperative of [true, false]) {
    const options = {
      protocol: 'websocket', phase: 'open', webSocketDisconnect: mode, withinMs: 200, controlWithinMs: 500,
      app: (url, { listenWebSocket }) => {
        const wss = new WebSocketServer({ noServer: true });
        return listenWebSocket((req, socket, head) => wss.handleUpgrade(req, socket, head, ws => {
          ws.on('error', () => {});
          const out = request(url, { agent: false }, res => {
            res.on('error', () => {});
            res.on('data', chunk => { if (ws.readyState === 1) ws.send(chunk); });
            res.on('end', () => { if (ws.readyState === 1) ws.close(1000); });
          });
          out.on('error', () => {});
          ws.once('close', () => { if (cooperative) out.destroy(); });
          out.end();
        }), tls);
      },
    };
    if (cooperative) {
      const result = await assertProtocolCancellation(options);
      assert.equal(result.connected.status, 'PASS');
      assert.equal(result.cancellation.status, 'PASS');
    } else {
      await assert.rejects(assertProtocolCancellation(options),
        error => error instanceof ContractAssertionError && error.result.status === 'CONTRACT_VIOLATION');
    }
  }
}
console.log('WSS close/terminate: cooperative and broken controls verified');
`);
  // Static arguments only; Windows needs a shell to launch the pnpm command shim.
  if (process.platform === 'win32') {
    run('pnpm.cmd install --ignore-scripts --config.hoist=false --reporter=append-only', [], dir, true);
  } else {
    run('pnpm', ['install', '--ignore-scripts', '--config.hoist=false', '--reporter=append-only'], dir);
  }
  const plainResult = run(process.execPath, ['--input-type=module', '-e', "import {createCancellationTester} from 'cancel-contract'; if(typeof createCancellationTester!=='function') process.exit(1);"], plain);
  if (plainResult) process.stdout.write(plainResult);
  process.stdout.write(run(process.execPath, [resolve(app, 'verify.mjs')], app));
  console.log('Isolated pnpm workspace consumer passed, including optional peer absent.');
} finally {
  // Only remove the unique directory created above, never a user checkout.
  scratch.dispose();
}
