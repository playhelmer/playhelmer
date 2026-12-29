import { test } from 'node:test';
import assert from 'node:assert/strict';
import { afterAppArmorEnforce, securityOptionSummary } from './isolation.mjs';
for (const actual of ['', 'unconfined', 'docker-default (complain)', 'custom (enforce)']) {
  test('startup stops before namespace/Chromium tests when AppArmor is ' + JSON.stringify(actual), async () => {
    const started = [], checks = [];
    await assert.rejects(afterAppArmorEnforce({ readCurrent: async () => actual,
      record: (name, passed, detail) => checks.push({ name, passed, detail }) }, async () => {
      started.push('namespace', 'Chromium');
    }), /namespace and Chromium tests were not started/);
    assert.deepEqual(started, []);
    assert.deepEqual(checks, [{ name: 'startup-apparmor-enforcing', passed: false,
      detail: { expected: 'docker-default (enforce)', actual } }]);
  });
}
test('unreadable runtime AppArmor is not enforcement evidence', async () => {
  let started = false;
  const checks = [];
  await assert.rejects(afterAppArmorEnforce({ readCurrent: async () => {
    throw Object.assign(Error('private diagnostic detail'), { code: 'EACCES' });
  }, record: (name, passed, detail) => checks.push({ name, passed, detail }) }, async () => { started = true; }));
  assert.equal(started, false);
  assert.deepEqual(checks[0].detail, { expected: 'docker-default (enforce)', actual: { unavailable: 'EACCES' } });
  assert(!JSON.stringify(checks).includes('private diagnostic detail'));
});
test('enforce check completes before namespace/Chromium tests', async () => {
  const order = [];
  await afterAppArmorEnforce({ readCurrent: async () => { order.push('read AppArmor'); return 'docker-default (enforce)\n'; },
    record: (name, passed, detail) => {
      assert(passed); assert.equal(detail.actual, detail.expected); order.push('record enforcement');
    } }, async () => { order.push('namespace', 'Chromium'); });
  assert.deepEqual(order, ['read AppArmor', 'record enforcement', 'namespace', 'Chromium']);
});
test('security option summary never includes Seccomp JSON or arbitrary options', () => {
  const summary = securityOptionSummary(['no-new-privileges', 'apparmor=docker-default',
    'seccomp={"private-marker":"must-not-log"}', 'other=private-marker']);
  assert.deepEqual(summary, { noNewPrivileges: true, apparmorDefaultRequested: true, customSeccompRequested: true });
  assert(!JSON.stringify(summary).includes('private-marker'));
});
