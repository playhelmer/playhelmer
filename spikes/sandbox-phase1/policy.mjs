// 評価スパイク専用。確認済みEngine既定JSONへの限定的な追加のみを生成する。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
export const TARGET_VERSION = '29.10.2';
export const NS_MASK = 0x7e020000;
export const USER = 0x10000000, PID = 0x20000000, NET = 0x40000000;
export const encode = value => JSON.stringify(value, null, 2) + '\n';
export const digest = data => createHash('sha256').update(data).digest('hex');
export function additions() {
  return [USER, USER | PID, USER | NET, USER | PID | NET, PID].map(flags => ({
    names: ['clone'], action: 'SCMP_ACT_ALLOW',
    args: [{ index: 0, value: NS_MASK, valueTwo: flags, op: 'SCMP_CMP_MASKED_EQ' }],
    comment: 'Phase 1: Chromium user/PID/network namespace creation (amd64 only)',
  })).concat([
    { names: ['unshare'], action: 'SCMP_ACT_ALLOW',
      args: [{ index: 0, value: USER, op: 'SCMP_CMP_EQ' }],
      comment: 'Phase 1: Chromium nested unprivileged userns availability check' },
    { names: ['chroot'], action: 'SCMP_ACT_ALLOW',
      comment: 'Phase 1: Chromium drops filesystem access inside its own userns; kernel capability checks remain' },
  ]);
}
export function generate(raw, provenance, server) {
  assert.equal(server.Version, TARGET_VERSION, 'Target Docker Engine must be ' + TARGET_VERSION);
  assert(server.Arch === 'amd64' && server.Os === 'linux', 'Only Linux amd64 was reviewed');
  for (const field of ['engineVersion', 'engineGitCommit', 'baselineSha256', 'source', 'license', 'reviewedBy']) {
    assert(typeof provenance[field] === 'string' && provenance[field].trim(), 'Missing provenance: ' + field);
  }
  const commit = server.GitCommit;
  assert(typeof commit === 'string' && provenance.engineVersion === server.Version
    && (provenance.engineGitCommit === commit || (commit.length >= 7 && provenance.engineGitCommit.startsWith(commit))),
  'Provenance does not match the running Engine version/GitCommit');
  assert.equal(provenance.baselineSha256, digest(raw), 'Baseline SHA256 mismatch');
  const baseline = JSON.parse(raw.toString());
  assert(baseline.defaultAction === 'SCMP_ACT_ERRNO' && Array.isArray(baseline.syscalls),
    'Expected a reviewed Docker default deny-by-errno profile');
  const candidate = structuredClone(baseline);
  candidate.syscalls.push(...additions());
  return candidate;
}
export function verify(raw, candidate, manifest) {
  const expected = JSON.parse(raw.toString());
  expected.syscalls.push(...additions());
  assert.deepEqual(candidate, expected, 'Policy differs from the reviewed additive delta');
  assert.equal(manifest.baselineSha256, digest(raw), 'Baseline hash mismatch');
  assert.equal(manifest.candidateSha256, digest(encode(candidate)), 'Candidate hash mismatch');
}
// 単一の変更区間を前後3行のコンテキスト付きunified diffとして出力。外部diff/Pythonは不要。
export function policyDiff(baseline, candidate) {
  const a = encode(baseline).trimEnd().split('\n'), b = encode(candidate).trimEnd().split('\n');
  let prefix = 0, suffix = 0;
  while (prefix < Math.min(a.length, b.length) && a[prefix] === b[prefix]) prefix++;
  if (prefix === a.length && prefix === b.length) return '';
  while (suffix < Math.min(a.length, b.length) - prefix && a.at(-suffix - 1) === b.at(-suffix - 1)) suffix++;
  const start = Math.max(0, prefix - 3), tail = Math.min(3, suffix);
  const lines = [...a.slice(start, prefix).map(l => ' ' + l),
    ...a.slice(prefix, a.length - suffix).map(l => '-' + l),
    ...b.slice(prefix, b.length - suffix).map(l => '+' + l),
    ...a.slice(a.length - suffix, a.length - suffix + tail).map(l => ' ' + l)];
  return `--- Docker-29.10.2-default\n+++ phase1-candidate\n@@ -${start + 1},${a.length - suffix + tail - start} +${start + 1},${b.length - suffix + tail - start} @@\n` + lines.join('\n') + '\n';
}
