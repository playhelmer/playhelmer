// 作成時の設定要求と、実行時の適用証拠を区別する。inspect全体はログに渡さない。
import assert from 'node:assert/strict';
export function createdConfigurationChecks(info, binds) {
  const hc = info.HostConfig ?? {}, mounts = info.Mounts ?? [], options = hc.SecurityOpt ?? [];
  const mountedBinds = mounts.filter(m => m.Type === 'bind');
  const apparmorRequests = options.filter(x => typeof x === 'string' && x.startsWith('apparmor='))
    .map(x => x.slice('apparmor='.length));
  const checks = [];
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const add = (name, expected, actual, passed = equal(expected, actual)) =>
    checks.push({ name, expected, actual: actual === undefined ? null : actual, passed: Boolean(passed) });
  add('created-status', 'created', info.State?.Status);
  add('network-mode', 'none', hc.NetworkMode);
  add('networks', ['none'], Object.keys(info.NetworkSettings?.Networks ?? {}).sort());
  add('privileged', false, hc.Privileged);
  add('cap-add', 'none', hc.CapAdd ?? null, !hc.CapAdd?.length);
  add('cap-drop', ['ALL'], hc.CapDrop, equal(hc.CapDrop?.map(x => x.toUpperCase()), ['ALL']));
  add('read-only-rootfs', true, hc.ReadonlyRootfs);
  add('user', 'vscode', info.Config?.User);
  add('pid-mode', 'not host', hc.PidMode, hc.PidMode !== 'host');
  add('ipc-mode', 'not host', hc.IpcMode, hc.IpcMode !== 'host');
  add('apparmor-request', ['docker-default'], apparmorRequests);
  // 空欄を許可するのはcreated時のメタデータだけ。適用済みとは判定しない。
  add('apparmor-created-metadata', ['', 'docker-default'], info.AppArmorProfile,
    ['', 'docker-default'].includes(info.AppArmorProfile));
  add('no-new-privileges-request', true, options.some(x => x.split('=')[0] === 'no-new-privileges'));
  add('bind-count', 3, mountedBinds.length);
  add('binds-read-only', true, mountedBinds.every(m => m.RW === false));
  add('bind-targets-and-sources', true, mountedBinds.every(m => binds.some(([src, dst]) => m.Source === src && m.Destination === dst))
    && binds.every(([src, dst]) => mountedBinds.some(m => m.Source === src && m.Destination === dst)));
  add('unexpected-mounts', [], mounts.filter(m => m.Type !== 'bind'
    && !(m.Type === 'tmpfs' && ['/tmp', '/dev/shm'].includes(m.Destination)))
    .map(m => ({ type: m.Type, destination: m.Destination })));
  return checks;
}
export function securityOptionSummary(options) {
  // seccomp=の値にJSON本体が入る場合があるため、既知の設定要求の有無だけを記録。
  return { noNewPrivileges: options.some(x => x.split('=')[0] === 'no-new-privileges'),
    apparmorDefaultRequested: options.includes('apparmor=docker-default'),
    customSeccompRequested: options.some(x => x.startsWith('seccomp=') && x !== 'seccomp=unconfined') };
}
export async function afterAppArmorEnforce({ readCurrent, record }, proceed) {
  const expected = 'docker-default (enforce)';
  let actual;
  try { actual = (await readCurrent()).trim(); }
  catch (error) { actual = { unavailable: error.code ?? 'UNKNOWN' }; }
  const passed = actual === expected;
  record('startup-apparmor-enforcing', passed, { expected, actual });
  assert(passed, 'Startup AppArmor enforcement not confirmed; namespace and Chromium tests were not started');
  return proceed(actual);
}
