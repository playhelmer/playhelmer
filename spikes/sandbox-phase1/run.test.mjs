import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HERE, run, prepare } from './run.mjs';
import { generate, encode, digest } from './policy.mjs';
import { ACCEPTANCE_VERSION } from './evidence.mjs';
const gcpSecurity = ['name=apparmor,profile=default', 'name=seccomp,profile=builtin', 'name=cgroupns'];
function exercise({ acceptanceVersion = ACCEPTANCE_VERSION, security = ['name=apparmor', 'name=seccomp,profile=builtin'], rejectBeforeCreate = false, policy = 'candidate', appArmorProfile = '', appArmorOption = 'apparmor=docker-default', configChanges = {}, expectedMismatches = [], runtimeAppArmor = 'docker-default (enforce)', stateStatus = 'exited', isolation = 'none', smokeResult = 'PASS', startCode = 0, timeout = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'phase1-node-test-'));
  try {
    const deps = join(root, 'deps'), browsers = join(root, 'browsers'), bundle = join(root, 'bundle');
    for (const p of [deps, browsers, bundle]) mkdirSync(p);
    mkdirSync(join(deps, 'playwright-core'));
    writeFileSync(join(deps, 'playwright-core/package.json'), '{}');
    const engine = { Version: '29.10.2', GitCommit: 'fixture', Arch: 'amd64', Os: 'linux' };
    const raw = Buffer.from('{"defaultAction":"SCMP_ACT_ERRNO","syscalls":[]}');
    const provenance = { engineVersion: '29.10.2', engineGitCommit: 'fixture', baselineSha256: digest(raw),
      source: 'test fixture', license: 'fixture', reviewedBy: 'test' };
    const candidate = generate(raw, provenance, engine);
    writeFileSync(join(bundle, 'baseline.json'), raw);
    writeFileSync(join(bundle, 'candidate.json'), encode(candidate));
    writeFileSync(join(bundle, 'manifest.json'), encode({ provenance,
      baselineSha256: digest(raw), candidateSha256: digest(encode(candidate)) }));
    const calls = [];
    function call(args, options = {}) {
      calls.push(args);
      let data = '';
      if (args[0] === 'version') data = encode(engine);
      else if (args[0] === 'info') data = encode(security);
      else if (args[0] === 'image') data = encode([{ Id: 'sha256:fixture', Architecture: 'amd64', Os: 'linux' }]);
      else if (args[0] === 'create') data = 'owned-container';
      else if (args[0] === 'start') {
        if (timeout) throw Error('simulated Docker attach timeout');
        const evidence = { acceptanceVersion, result: smokeResult, checks: [{ passed: smokeResult === 'PASS' }, { name: 'startup-apparmor-enforcing', passed: runtimeAppArmor === 'docker-default (enforce)', detail: { expected: 'docker-default (enforce)', actual: runtimeAppArmor } }] };
        if (acceptanceVersion === null) delete evidence.acceptanceVersion;
        writeFileSync(options.stdio[1], encode(evidence));
        return { status: startCode };
      } else if (args[1] === '--format') {
        data = encode({ Status: stateStatus, Running: false, ExitCode: 0, OOMKilled: false, Error: '' });
      } else if (args[0] === 'inspect') {
        data = encode([{ HostConfig: { NetworkMode: isolation, Privileged: false, CapAdd: null,
          CapDrop: ['ALL'], ReadonlyRootfs: true, SecurityOpt: ['no-new-privileges', 'seccomp={"secret-test-sentinel":true}', ...(appArmorOption ? [appArmorOption] : [])], ...configChanges },
        State: { Status: 'created' }, Config: { User: 'vscode', Env: ['CREDENTIAL=env-secret-sentinel'] }, AppArmorProfile: appArmorProfile, NetworkSettings: { Networks: { none: {} } },
        Mounts: [[HERE, '/opt/smoke'], [deps, '/opt/deps'], [browsers, '/opt/browsers']]
          .map(([Source, Destination]) => ({ Type: 'bind', RW: false, Source, Destination })) }]);
      }
      return { status: 0, stdout: data, stderr: '' };
    }
    let error;
    try { run({ bundle, deps, browsers, image: 'image', 'host-ip': '10.10.0.2', out: join(root, 'out'), policy }, call); }
    catch (e) { error = e; }
    if (rejectBeforeCreate) {
      assert(error, 'Invalid security prerequisites must fail');
      assert.match(error.message, /Expected AppArmor and built-in default Seccomp/);
      assert.deepEqual(calls.map(c => c[0]), ['version', 'info']);
      assert(!existsSync(join(root, 'out')), 'No evidence directory or container may be created');
      return error;
    }
    assert.deepEqual(calls.at(-1), ['rm', '-f', 'owned-container']);
    const create = calls.find(c => c[0] === 'create');
    for (const arg of ['--network=none', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--security-opt=apparmor=docker-default', '--entrypoint=/usr/bin/env', '-i']) assert(create.includes(arg));
    assert(!create.some(a => /OPENAI|SYS_ADMIN|unconfined/.test(a)));
    assert.equal(create.filter(a => a.startsWith('type=bind,')).length, 3);
    const diagnostics = JSON.parse(readFileSync(join(root, 'out/configuration-checks.json'), 'utf8'));
    assert.equal(diagnostics.stage, 'created');
    assert.equal(diagnostics.apparmorRuntimeConfirmed, false);
    for (const name of expectedMismatches) {
      const mismatch = diagnostics.checks.find(c => c.name === name);
      assert(mismatch && mismatch.passed === false, 'Missing mismatch: ' + name);
      assert(Object.hasOwn(mismatch, 'expected') && Object.hasOwn(mismatch, 'actual'));
    }
    if (expectedMismatches.length) {
      assert(error);
      assert(!calls.some(c => c[0] === 'start'), 'Invalid created configuration must never start');
    }
    const logs = readFileSync(join(root, 'out/configuration-checks.json'), 'utf8')
      + (existsSync(join(root, 'out/container.json')) ? readFileSync(join(root, 'out/container.json'), 'utf8') : '');
    assert(!logs.includes('secret-test-sentinel') && !logs.includes('env-secret-sentinel'));
    return error;
  } finally { rmSync(root, { recursive: true, force: true }); }
}
test('hardened launch and cleanup', () => assert.equal(exercise(), undefined));
test('created but never started is not success', () => assert(exercise({ stateStatus: 'created' })));
test('changed isolation is rejected and cleaned up', () => assert(exercise({ isolation: 'host' })));
test('zero exit with failed evidence is not success', () => assert(exercise({ smokeResult: 'FAIL' })));
test('failed attach is not success', () => assert(exercise({ startCode: 1 })));
test('attach timeout still cleans up owned container', () => assert(exercise({ timeout: true })));
test('prepare writes exact pinned candidate and preserves baseline', () => {
  const root = mkdtempSync(join(tmpdir(), 'phase1-prepare-test-'));
  try {
    const baseline = join(HERE, 'seccomp/docker-29.10.2-default.json');
    const args = { baseline, provenance: join(HERE, 'seccomp/provenance.json'), out: join(root, 'out') };
    prepare(args, () => ({ stdout: encode({ Version: '29.10.2', GitCommit: 'd47b472', Arch: 'amd64', Os: 'linux' }) }));
    assert.equal(readFileSync(join(args.out, 'candidate.json'), 'utf8'), readFileSync(join(HERE, 'seccomp/candidate.json'), 'utf8'));
    assert.deepEqual(readFileSync(join(args.out, 'baseline.json')), readFileSync(baseline));
    assert.equal(readFileSync(join(args.out, 'policy.diff'), 'utf8'), readFileSync(join(HERE, 'seccomp/policy.diff'), 'utf8'));
    assert.throws(() => prepare(args, () => ({ stdout: encode({ Version: '29.9.2' }) })));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const policy of ['baseline', 'candidate']) {
  test('GCP measured SecurityOptions accepted for ' + policy, () => {
    assert.equal(exercise({ security: gcpSecurity, policy }), undefined);
  });
}
for (const [name, security] of [
  ['AppArmor missing', ['name=seccomp,profile=builtin']],
  ['unexpected AppArmor profile', ['name=apparmor,profile=custom', 'name=seccomp,profile=builtin']],
  ['unconfined AppArmor profile', ['name=apparmor,profile=unconfined', 'name=seccomp,profile=builtin']],
  ['AppArmor lookalike', ['name=apparmor-disabled', 'name=seccomp,profile=builtin']],
  ['conflicting AppArmor entries', [...gcpSecurity, 'name=apparmor,profile=custom']],
  ['Seccomp missing', ['name=apparmor,profile=default']],
  ['non-builtin Seccomp', ['name=apparmor,profile=default', 'name=seccomp,profile=custom']],
]) {
  test(name + ' rejected before container creation', () => {
    exercise({ security, rejectBeforeCreate: true });
  });
}

test('created GCP metadata may be empty but is not runtime evidence', () => {
  assert.equal(exercise({ security: gcpSecurity, appArmorProfile: '' }), undefined);
});
test('created docker-default metadata remains accepted', () => {
  assert.equal(exercise({ appArmorProfile: 'docker-default' }), undefined);
});
for (const appArmorOption of ['', 'apparmor=unconfined', 'apparmor=custom']) {
  test('missing/disabled/unexpected AppArmor request rejected: ' + appArmorOption, () => {
    exercise({ appArmorOption, expectedMismatches: ['apparmor-request'] });
  });
}
for (const appArmorProfile of ['unconfined', 'custom']) {
  test('unexpected created AppArmor metadata rejected: ' + appArmorProfile, () => {
    exercise({ appArmorProfile, expectedMismatches: ['apparmor-created-metadata'] });
  });
}
test('each failed isolation condition has expected and actual, and prevents start', () => {
  exercise({ isolation: 'host', configChanges: { Privileged: true, ReadonlyRootfs: false },
    expectedMismatches: ['network-mode', 'privileged', 'read-only-rootfs'] });
});
test('zero exit and PASS result cannot hide runtime AppArmor failure', () => {
  assert(exercise({ runtimeAppArmor: 'unconfined' }));
});

test('old or missing acceptance version is never reinterpreted as a v2 success', () => {
  for (const acceptanceVersion of [undefined, 'phase1-v1']) {
    // Null instructs the mock to omit the acceptanceVersion field.
    assert(exercise({ acceptanceVersion: acceptanceVersion ?? null }));
  }
});
