// フェーズ1専用。既存Playwright設定・fixture・モデルは読み込まない。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile, readlink, readdir } from 'node:fs/promises';
import { networkInterfaces, release } from 'node:os';
import { createServer } from 'node:http';
import { createConnection, isIPv4 } from 'node:net';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { ACCEPTANCE_VERSION, capsZero, rendererChecks, sandboxFlagsEnabled, snapshotStability } from './evidence.mjs';

import { collectNamespaceParents } from './namespace-proof.mjs';
import { endpoints, nodeNetworkUnreachable, browserNetworkUnreachable } from './network.mjs';
import { afterAppArmorEnforce } from './isolation.mjs';

const require = createRequire(import.meta.url);
const report = { scope: 'phase1-preparation-only', acceptanceVersion: ACCEPTANCE_VERSION, platform: process.platform,
  node: process.version, startedAt: new Date().toISOString(), checks: [], namespaceProbe: null, renderers: [], result: 'FAIL' };
const check = (name, condition, detail) => {
  report.checks.push({ name, passed: Boolean(condition), detail });
};
async function snapshot(pid) {
  const root = `/proc/${pid}`;
  const status = Object.fromEntries((await readFile(root + '/status', 'utf8')).split('\n')
    .filter(x => x.includes(':')).map(x => { const i = x.indexOf(':'); return [x.slice(0, i), x.slice(i + 1).trim()]; }));
  const ns = {};
  for (const kind of ['user', 'pid', 'net', 'mnt']) {
    try { ns[kind] = await readlink(root + '/ns/' + kind); }
    catch (e) { ns[kind] = { unavailable: e.code }; }
  }
  let uidMap, gidMap;
  try { uidMap = (await readFile(root + '/uid_map', 'utf8')).trim(); }
  catch (e) { uidMap = { unavailable: e.code }; }
  try { gidMap = (await readFile(root + '/gid_map', 'utf8')).trim(); }
  catch (e) { gidMap = { unavailable: e.code }; }
  let startTime;
  try {
    const stat = await readFile(root + '/stat', 'utf8');
    startTime = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)[19];
  } catch (e) { startTime = { unavailable: e.code }; }
  return { pid, startTime, status: Object.fromEntries(['Uid', 'Gid', 'NSpid', 'CapPrm', 'CapEff', 'CapInh', 'CapBnd',
    'CapAmb', 'NoNewPrivs', 'Seccomp', 'Seccomp_filters'].map(k => [k, status[k]])), ns, uidMap, gidMap };
}
function tcp(host, port) {
  return new Promise(resolve => {
    const s = createConnection({ host, port });
    s.setTimeout(2500);
    s.once('connect', () => { s.destroy(); resolve('CONNECTED'); });
    s.once('error', e => resolve(e.code));
    s.once('timeout', () => { s.destroy(); resolve('TIMEOUT'); });
  });
}
async function findShell() {
  const root = '/opt/browsers/chromium_headless_shell-1260';
  const found = [];
  async function walk(path, depth) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const next = path + '/' + entry.name;
      if (entry.isDirectory() && depth > 0) await walk(next, depth - 1);
      if (entry.isFile() && ['headless_shell', 'chrome-headless-shell'].includes(entry.name)) found.push(next);
    }
  }
  await walk(root, 3);
  assert.equal(found.length, 1, 'Expected exactly one rev 1260 headless shell');
  return found[0];
}
let browser, http;
try {
  report.stage = 'startup-apparmor';
  await afterAppArmorEnforce({ readCurrent: () => readFile('/proc/self/attr/current', 'utf8'), record: check }, async () => {
    report.stage = 'outer-isolation';
    report.kernel = { release: release(), arch: process.arch, platform: process.platform };
    try {
      const raw = (await readFile('/proc/sys/kernel/cap_last_cap', 'utf8')).trim();
      report.kernel.capLastCap = /^[0-9]+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null;
    } catch (error) { report.kernel.capLastCap = { unavailable: error.code }; }
    try { report.kernel.build = (await readFile('/proc/version', 'utf8')).trim(); }
    catch (error) { report.kernel.build = { unavailable: error.code }; }
    assert(isIPv4(process.env.PHASE1_HOST_IP), 'PHASE1_HOST_IP must be the VM NIC IPv4');
    const parent = await snapshot('self');
    report.parent = parent;
    report.apparmor = (await readFile('/proc/self/attr/current', 'utf8')).trim();
    check('non-root', process.getuid() !== 0, process.getuid());
    check('outer-capabilities-zero', capsZero(parent), parent.status);
    check('outer-no-new-privileges', parent.status.NoNewPrivs === '1');
    check('outer-seccomp-active', parent.status.Seccomp === '2' && Number(parent.status.Seccomp_filters) >= 1);
    check('apparmor-unchanged-enforcing', report.apparmor === 'docker-default (enforce)', report.apparmor);
    // Process env is cleared by env -i, not inherited from the host or image.
    const allowedEnv = new Set(['PATH', 'HOME', 'TMPDIR', 'PLAYWRIGHT_BROWSERS_PATH', 'DEBUG', 'PHASE1_HOST_IP']);
    check('environment-allowlist', Object.keys(process.env).every(k => allowedEnv.has(k)), Object.keys(process.env));
    const interfaces = networkInterfaces();
    check('loopback-only', Object.keys(interfaces).every(k => k === 'lo'), interfaces);
    const routes4 = await readFile('/proc/net/route', 'utf8');
    const routes6 = await readFile('/proc/net/ipv6_route', 'utf8');
    report.routes = { ipv4: routes4, ipv6: routes6 };
    check('no-ipv4-routes', routes4.trim().split('\n').length === 1);
    check('no-nonloopback-ipv6-routes', routes6.trim().split('\n').filter(Boolean)
      .every(l => l.trim().split(/\s+/).at(-1) === 'lo'));
    const probe = spawnSync('/usr/bin/unshare', ['--user', '--map-root-user', '/usr/bin/true'],
      { encoding: 'utf8', timeout: 5000, env: { PATH: process.env.PATH, HOME: '/tmp' } });
    report.namespaceProbe = { operation: 'unshare user + own UID/GID map',
      status: probe.status, signal: probe.signal, stderr: probe.stderr, error: probe.error?.message };
    check('user-namespace-probe', probe.status === 0, report.namespaceProbe);
    http = createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><title>Phase 1</title><h1>Sandbox smoke</h1>');
    });
    http.listen(0, '127.0.0.1');
    await once(http, 'listening');
    const port = http.address().port;
    check('node-loopback', await tcp('127.0.0.1', port) === 'CONNECTED');
    const targets = endpoints(process.env.PHASE1_HOST_IP);
    for (const e of targets.node) {
      const result = await tcp(e.host, e.port);
      check('node-blocks-' + e.name, nodeNetworkUnreachable(result), { ...e, result });
    }
    check('playwright-version', require('/opt/deps/playwright-core/package.json').version === '1.66.1',
      require('/opt/deps/playwright-core/package.json').version);
    // Do not try a weaker configuration if any outer-isolation prerequisite fails.
    assert(report.checks.every(c => c.passed), 'Outer isolation / namespace prerequisite failed');
    const executablePath = await findShell();
    report.executable = { path: executablePath, sha256: createHash('sha256')
      .update(await readFile(executablePath)).digest('hex') };
    const { chromium } = require('/opt/deps/playwright-core');
    browser = await chromium.launch({ executablePath, headless: true, chromiumSandbox: true, timeout: 15000,
      env: { PATH: process.env.PATH, HOME: '/tmp', TMPDIR: '/tmp', PLAYWRIGHT_BROWSERS_PATH: '/opt/browsers' } });
    report.browserVersion = browser.version();
    check('runtime-browser-version', report.browserVersion === '161.0.8219.4', report.browserVersion);
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/`, { timeout: 5000 });
    check('browser-loopback-page', await page.locator('h1').innerText() === 'Sandbox smoke');
    const session = await browser.newBrowserCDPSession();
    const info = await session.send('SystemInfo.getProcessInfo');
    const browserPid = info.processInfo.find(p => p.type === 'browser')?.id;
    assert(browserPid, 'CDP browser PID missing');
    const argv = (await readFile(`/proc/${browserPid}/cmdline`, 'utf8')).split('\0').filter(Boolean);
    report.browserArgv = argv;
    check('no-sandbox-disabling-flags', sandboxFlagsEnabled(argv), argv);
    const renderers = info.processInfo.filter(p => p.type === 'renderer');
    check('renderer-exists', renderers.length > 0);
    for (const processInfo of renderers) {
      const renderer = await snapshot(processInfo.id);
      const namespaceParents = collectNamespaceParents();
      const afterObservation = await snapshot(processInfo.id);
      renderer.stability = snapshotStability(renderer, afterObservation);
      renderer.namespaceParents = namespaceParents;
      report.renderers.push(renderer);
      for (const [name, passed, detail] of rendererChecks(renderer, parent, { kernel: report.kernel, namespaceParents })) {
        check('renderer-' + name + '-' + processInfo.id, passed, detail);
      }
    }
    if (!report.checks.every(c => c.passed)) {
      report.result = 'FAIL_OR_INSUFFICIENT_EVIDENCE';
      throw Error('Renderer isolation evidence incomplete; subsequent browser network tests were not started');
    }
    // No routes, proxy, routing handlers, or model involved. A timeout alone is not a pass.
    for (const e of targets.browser) {
      const host = e.host.includes(':') ? `[${e.host}]` : e.host;
      const url = `https://${host}:${e.port}/`;
      let result = 'CONNECTED';
      try { await page.goto(url, { timeout: 5000, waitUntil: 'commit' }); }
      catch (error) { result = error.message.split('\n')[0]; }
      check('browser-blocks-' + e.name, browserNetworkUnreachable(result), result);
    }
    const after = await snapshot('self');
    check('outer-privileges-still-minimal', capsZero(after) && after.status.NoNewPrivs === '1');
    check('outer-network-namespace-unchanged', after.ns.net === parent.ns.net);
    report.result = report.checks.every(c => c.passed) ? 'PASS' : 'FAIL_OR_INSUFFICIENT_EVIDENCE';
  });
} catch (error) {
  report.error = { name: error.name, message: error.message };
} finally {
  await browser?.close().catch(() => {});
  http?.close();
  report.finishedAt = new Date().toISOString();
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.result === 'PASS' ? 0 : 1;
}
