#!/usr/bin/env node
// ホスト設定を変えず、承認されたフェーズ1診断だけを実行する。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, realpathSync, statSync, openSync, closeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { isIPv4 } from 'node:net';
import { release } from 'node:os';
import { additions, digest, encode, generate, verify, policyDiff } from './policy.mjs';
import { createdConfigurationChecks, securityOptionSummary } from './isolation.mjs';
import { ACCEPTANCE_VERSION } from './evidence.mjs';
export const HERE = dirname(fileURLToPath(import.meta.url));
const jsonFile = path => JSON.parse(readFileSync(path, 'utf8'));
const writeJSON = (path, value) => writeFileSync(path, encode(value));
const dockerEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('DOCKER_')));
export function docker(args, { check = true, timeout = 30000, stdio } = {}) {
  const result = spawnSync('docker', ['--host=unix:///var/run/docker.sock', ...args],
    { env: dockerEnv(), encoding: 'utf8', timeout, ...(stdio ? { stdio } : {}) });
  if (result.error) throw result.error;
  if (check && result.status !== 0) throw Error(`Docker ${args[0]} failed (exit ${result.status}): ${result.stderr ?? ''}`);
  return result;
}
function existingDir(value) {
  const path = realpathSync(value);
  assert(statSync(path).isDirectory() && !/[,\n\r]/.test(path), 'Expected directory without comma/newline: ' + path);
  return path;
}
function freshDir(value) {
  const path = resolve(value);
  mkdirSync(dirname(path), { recursive: true });
  mkdirSync(path, { mode: 0o700 }); // Existing evidence is never overwritten.
  return realpathSync(path);
}
export function prepare(args, call = docker) {
  const raw = readFileSync(args.baseline), provenance = jsonFile(args.provenance);
  const engine = JSON.parse(call(['version', '--format', '{{json .Server}}']).stdout);
  const candidate = generate(raw, provenance, engine);
  const out = freshDir(args.out), encoded = encode(candidate);
  writeFileSync(join(out, 'baseline.json'), raw);
  writeFileSync(join(out, 'candidate.json'), encoded);
  writeJSON(join(out, 'manifest.json'), { schema: 1, acceptanceVersion: ACCEPTANCE_VERSION, engineVersion: engine.Version,
    engineGitCommit: engine.GitCommit, arch: engine.Arch, baselineSha256: digest(raw),
    candidateSha256: digest(encoded), provenance, additions: additions() });
  writeFileSync(join(out, 'policy.diff'), policyDiff(JSON.parse(raw.toString()), candidate));
  console.log('Prepared reviewed delta:', out);
}
export function run(args, call = docker) {
  const bundle = existingDir(args.bundle), raw = readFileSync(join(bundle, 'baseline.json'));
  const candidate = jsonFile(join(bundle, 'candidate.json')), manifest = jsonFile(join(bundle, 'manifest.json'));
  const engine = JSON.parse(call(['version', '--format', '{{json .Server}}']).stdout);
  generate(raw, manifest.provenance, engine);
  verify(raw, candidate, manifest);
  const security = JSON.parse(call(['info', '--format', '{{json .SecurityOptions}}']).stdout);
  const apparmor = Array.isArray(security)
    ? security.filter(entry => typeof entry === 'string' && entry.split(',')[0] === 'name=apparmor') : [];
  assert(apparmor.length === 1 && ['name=apparmor', 'name=apparmor,profile=default'].includes(apparmor[0])
    && security.includes('name=seccomp,profile=builtin'),
    'Expected AppArmor and built-in default Seccomp; inspect daemon prerequisites without changing them');
  assert(isIPv4(args['host-ip']), 'Supply the VM NIC IPv4 address');
  const octets = args['host-ip'].split('.').map(Number);
  assert(octets[0] !== 127 && octets[0] !== 0 && octets[0] < 224 && !(octets[0] === 169 && octets[1] === 254),
    'Supply the VM NIC IPv4 address, not loopback/link-local/multicast');
  assert(['baseline', 'candidate'].includes(args.policy), 'Unknown policy');
  const deps = existingDir(args.deps), browsers = existingDir(args.browsers);
  const image = JSON.parse(call(['image', 'inspect', args.image]).stdout)[0];
  assert(image.Architecture === 'amd64' && image.Os === 'linux', 'Image must be linux/amd64');
  assert(statSync(join(deps, 'playwright-core/package.json')).isFile(), '--deps must be prepared node_modules');
  const out = freshDir(args.out), policy = join(bundle, args.policy === 'baseline' ? 'baseline.json' : 'candidate.json');
  const binds = [[HERE, '/opt/smoke'], [deps, '/opt/deps'], [browsers, '/opt/browsers']];
  const command = ['create', '--pull=never', '--network=none', '--cap-drop=ALL',
    '--security-opt=no-new-privileges', '--security-opt=apparmor=docker-default', '--security-opt=seccomp=' + policy, '--user=vscode',
    '--read-only', '--init', '--pids-limit=256', '--memory=2g', '--cpus=2',
    '--tmpfs=/tmp:rw,nosuid,nodev,mode=1777,size=512m', '--shm-size=256m',
    '--workdir=/tmp', '--entrypoint=/usr/bin/env'];
  for (const [src, dst] of binds) command.push('--mount', `type=bind,src=${src},dst=${dst},readonly`);
  command.push(image.Id, '-i', 'PATH=/opt/node/bin:/usr/local/bin:/usr/bin:/bin', 'HOME=/tmp', 'TMPDIR=/tmp',
    'PLAYWRIGHT_BROWSERS_PATH=/opt/browsers', 'DEBUG=pw:browser', 'PHASE1_HOST_IP=' + args['host-ip'],
    'node', '/opt/smoke/smoke.mjs');
  let cid;
  try {
    cid = call(command).stdout.trim();
    const info = JSON.parse(call(['inspect', cid]).stdout)[0], hc = info.HostConfig ?? {};
    const mountedBinds = (info.Mounts ?? []).filter(m => m.Type === 'bind');
    const checks = createdConfigurationChecks(info, binds);
    writeJSON(join(out, 'configuration-checks.json'), { stage: 'created',
      apparmorRuntimeConfirmed: false, checks });
    const failures = checks.filter(c => !c.passed);
    assert(failures.length === 0, 'Container isolation settings do not match acceptance conditions: '
      + failures.map(c => c.name).join(', ') + '; see configuration-checks.json for expected/actual');
    const sysctls = {};
    for (const key of ['kernel/unprivileged_userns_clone', 'kernel/apparmor_restrict_unprivileged_userns', 'user/max_user_namespaces']) {
      try { sysctls[key] = readFileSync('/proc/sys/' + key, 'utf8').trim(); }
      catch (error) { sysctls[key] = { unavailable: error.code }; }
    }
    writeJSON(join(out, 'container.json'), { stage: 'created', acceptanceVersion: ACCEPTANCE_VERSION, id: cid, image: image.Id, kernel: release(), securityOptions: security,
      sysctls, engine: Object.fromEntries(['Version', 'GitCommit', 'Arch', 'Os'].map(k => [k, engine[k]])),
      apparmor: { requested: 'docker-default', createdMetadata: info.AppArmorProfile, runtimeConfirmed: false }, policy: args.policy, baselineSha256: manifest.baselineSha256,
      candidateSha256: manifest.candidateSha256,
      mounts: mountedBinds.map(m => ({ source: m.Source, destination: m.Destination, rw: m.RW })),
      network: hc.NetworkMode, capDrop: hc.CapDrop, securityOptionsRequested: securityOptionSummary(hc.SecurityOpt),
      readOnly: hc.ReadonlyRootfs, user: info.Config.User, hostIPv4: args['host-ip'] });
    const stdout = openSync(join(out, 'stdout.log'), 'w'), stderr = openSync(join(out, 'stderr.log'), 'w');
    let attached;
    try { attached = call(['start', '-a', cid], { check: false, timeout: 120000, stdio: ['ignore', stdout, stderr] }); }
    finally { closeSync(stdout); closeSync(stderr); }
    const state = JSON.parse(call(['inspect', '--format', '{{json .State}}', cid]).stdout);
    writeJSON(join(out, 'state.json'), state);
    assert(attached.status === 0 && state.Status === 'exited' && !state.Running && state.ExitCode === 0
      && !state.OOMKilled && !state.Error, 'Smoke did not pass; inspect stdout.log/stderr.log/state.json');
    const evidence = jsonFile(join(out, 'stdout.log'));
    assert(evidence.acceptanceVersion === ACCEPTANCE_VERSION && evidence.result === 'PASS' && Array.isArray(evidence.checks) && evidence.checks.length > 0
      && evidence.checks.every(c => c.passed === true)
      && evidence.checks.some(c => c.name === 'startup-apparmor-enforcing' && c.passed === true
        && c.detail?.expected === 'docker-default (enforce)' && c.detail?.actual === 'docker-default (enforce)'), 'Smoke evidence is absent or incomplete');
    console.log(`Smoke passed (${args.policy}); evidence:`, out);
  } finally {
    if (cid) assert.equal(call(['rm', '-f', cid], { check: false }).status, 0,
      'Owned container cleanup failed; remove container ' + cid);
    console.log('Evidence directory:', out);
  }
}
export function main(argv = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options:
    Object.fromEntries(['baseline', 'provenance', 'out', 'bundle', 'image', 'deps', 'browsers', 'host-ip', 'policy', 'help']
      .map(k => [k, { type: k === 'help' ? 'boolean' : 'string' }])) });
  if (values.help) {
    console.log('node run.mjs prepare --out DIR [--baseline JSON --provenance JSON]\nnode run.mjs run --bundle DIR --image IMAGE --deps DIR --browsers DIR --host-ip IPv4 --out DIR [--policy baseline|candidate]');
    return;
  }
  assert(positionals.length === 1 && ['prepare', 'run'].includes(positionals[0]), 'Expected prepare or run');
  const command = positionals[0];
  for (const key of command === 'prepare' ? ['out'] : ['bundle', 'image', 'deps', 'browsers', 'host-ip', 'out']) {
    assert(values[key], 'Missing --' + key);
  }
  const args = { baseline: join(HERE, 'seccomp/docker-29.10.2-default.json'),
    provenance: join(HERE, 'seccomp/provenance.json'), policy: 'candidate', ...values };
  (command === 'prepare' ? prepare : run)(args);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { main(); } catch (error) { console.error('STOP:', error.message); process.exitCode = 1; }
}
