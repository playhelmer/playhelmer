import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { additions, digest, encode, generate, verify, policyDiff, NS_MASK, USER, PID, NET } from './policy.mjs';
function fixture() {
  const raw = Buffer.from(JSON.stringify({ defaultAction: 'SCMP_ACT_ERRNO', syscalls: [
    { names: ['clone3'], action: 'SCMP_ACT_ERRNO', errnoRet: 38 },
    { names: ['chroot'], action: 'SCMP_ACT_ALLOW', includes: { caps: ['CAP_SYS_CHROOT'] } },
  ] }));
  const server = { Version: '29.10.2', GitCommit: 'fixture', Arch: 'amd64', Os: 'linux' };
  const provenance = { engineVersion: '29.10.2', engineGitCommit: 'fixture', baselineSha256: digest(raw),
    source: 'unit test fixture; not a Docker default', license: 'fixture', reviewedBy: 'test' };
  return { raw, server, provenance };
}
test('preserves baseline and only adds reviewed rules; rejects tampering', () => {
  const { raw, server, provenance } = fixture();
  const p = generate(raw, provenance, server);
  assert.deepEqual(p.syscalls.slice(0, -7), JSON.parse(raw).syscalls);
  assert.deepEqual(p.syscalls.slice(-7), additions());
  const manifest = { baselineSha256: digest(raw), candidateSha256: digest(encode(p)) };
  verify(raw, p, manifest);
  p.syscalls[0].action = 'SCMP_ACT_ALLOW';
  assert.throws(() => verify(raw, p, manifest));
});
test('rejects wrong version, architecture, commit, hash and missing review', () => {
  const { raw, server, provenance } = fixture();
  for (const [k, v] of [['Version', '29.9.2'], ['Arch', 'arm64'], ['GitCommit', 'different']]) {
    assert.throws(() => generate(raw, provenance, { ...server, [k]: v }));
  }
  for (const [k, v] of [['baselineSha256', 'wrong'], ['reviewedBy', '']]) {
    assert.throws(() => generate(raw, { ...provenance, [k]: v }, server));
  }
});
test('pinned baseline, candidate bytes/hash and diff stay identical after Node migration', () => {
  const read = name => readFileSync(new URL('./seccomp/' + name, import.meta.url));
  const raw = read('docker-29.10.2-default.json'), provenance = JSON.parse(read('provenance.json'));
  const server = { Version: '29.10.2', GitCommit: 'd47b472', Arch: 'amd64', Os: 'linux' };
  const candidate = generate(raw, provenance, server);
  assert.equal(encode(candidate), read('candidate.json').toString());
  assert.equal(digest(raw), '6416b47770785a41ac59073cdc77d9fe98517df2799dc83ef207e622de3053f6');
  assert.equal(digest(encode(candidate)), '4dc81c0d5fd1e5fa16309c06877b5742d1dbff6f74f142966d017e502ad39af0');
  assert.equal(policyDiff(JSON.parse(raw), candidate), read('policy.diff').toString());
  assert.throws(() => generate(raw, provenance, { ...server, GitCommit: 'd47' }));
});
test('namespace additions exclude mount, cgroup, setns and clone3', () => {
  const r = additions();
  assert.deepEqual(r.slice(0, 5).map(x => x.args[0].valueTwo), [USER, USER | PID, USER | NET, USER | PID | NET, PID]);
  assert(r.slice(0, 5).every(x => x.args[0].value === NS_MASK));
  assert(!r.some(x => x.names.includes('setns') || x.names.includes('clone3')));
  assert.deepEqual(r[5].args, [{ index: 0, value: USER, op: 'SCMP_CMP_EQ' }]);
});
