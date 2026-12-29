// 受入条件v2。外側の全Capabilityゼロと、rendererの限定的Bnd例外を分離する。
import { userNamespaceAncestry } from './namespace-proof.mjs';
export const ACCEPTANCE_VERSION = 'phase1-v2';
export const REVIEWED_KERNEL = Object.freeze({ release: '7.0.0-1022-gcp', capLastCap: 40,
  arch: 'x64', platform: 'linux', fullBoundingMask: '000001ffffffffff' });
const liveCaps = ['CapPrm', 'CapEff', 'CapInh', 'CapAmb'];
export function capability(value) {
  return typeof value === 'string' && /^[0-9a-fA-F]{16}$/.test(value) ? BigInt('0x' + value) : null;
}
export function capsZero(p) {
  return [...liveCaps, 'CapBnd'].every(k => capability(p.status[k]) === 0n);
}
function nspids(p) { return (p.status.NSpid ?? '').split(/\s+/).filter(Boolean); }
function identity(p, key) {
  const fields = p.status[key]?.split(/\s+/);
  if (fields?.length !== 4 || !fields.every(x => /^[0-9]+$/.test(x))) return null;
  const values = fields.map(BigInt);
  return values[0] > 0n && values.every(x => x === values[0]) ? values[0] : null;
}
function singleIdentityMap(map, id) {
  if (typeof map !== 'string' || id === null) return false;
  const rows = map.trim().split('\n');
  const fields = rows[0]?.trim().split(/\s+/);
  return rows.length === 1 && fields.length === 3 && fields.every(x => /^[0-9]+$/.test(x))
    && BigInt(fields[0]) === id && BigInt(fields[1]) === id && BigInt(fields[2]) === 1n;
}
export function rendererChecks(renderer, parent, observations = {}) {
  const uid = identity(parent, 'Uid'), gid = identity(parent, 'Gid');
  const limitedMaps = uid !== null && gid !== null && identity(renderer, 'Uid') === uid && identity(renderer, 'Gid') === gid
    && singleIdentityMap(renderer.uidMap, uid) && singleIdentityMap(renderer.gidMap, gid);
  const ancestry = userNamespaceAncestry(parent.ns.user, renderer.ns.user, observations.namespaceParents);
  const kernel = observations.kernel;
  const reviewed = kernel?.release === REVIEWED_KERNEL.release && kernel.capLastCap === REVIEWED_KERNEL.capLastCap
    && kernel.arch === REVIEWED_KERNEL.arch && kernel.platform === REVIEWED_KERNEL.platform
    && typeof kernel.build === 'string' && kernel.build.startsWith('Linux version ' + REVIEWED_KERNEL.release + ' ');
  const liveZero = liveCaps.every(k => capability(renderer.status[k]) === 0n);
  const additionalSeccomp = renderer.status.Seccomp === '2'
    && /^[1-9][0-9]*$/.test(parent.status.Seccomp_filters ?? '')
    && /^[1-9][0-9]*$/.test(renderer.status.Seccomp_filters ?? '')
    && BigInt(renderer.status.Seccomp_filters) > BigInt(parent.status.Seccomp_filters);
  const nestedPid = nspids(renderer).length > nspids(parent).length && nspids(parent).length > 0;
  const distinct = ['user', 'pid', 'net'].every(kind => typeof renderer.ns[kind] === 'string'
    && typeof parent.ns[kind] === 'string' && renderer.ns[kind] !== parent.ns[kind]);
  const stable = renderer.stability?.verified === true;
  const bnd = capability(renderer.status.CapBnd);
  const full = BigInt('0x' + REVIEWED_KERNEL.fullBoundingMask);
  const exception = bnd === full && reviewed && limitedMaps && ancestry.verified && capsZero(parent)
    && liveZero && renderer.status.NoNewPrivs === '1' && parent.status.NoNewPrivs === '1'
    && additionalSeccomp && nestedPid && distinct && stable;
  const checks = [
    ['live-capabilities-zero', liveZero, Object.fromEntries(liveCaps.map(k => [k, renderer.status[k]]))],
    ['bounding-set', bnd === 0n || exception, { actual: renderer.status.CapBnd,
      expected: ['0000000000000000', REVIEWED_KERNEL.fullBoundingMask + ' (conditional)'],
      conditionalExceptionSatisfied: exception }],
    ['reviewed-kernel', reviewed, { expected: REVIEWED_KERNEL, actual: kernel }],
    ['limited-uid-gid-maps', limitedMaps, { uidMap: renderer.uidMap, gidMap: renderer.gidMap }],
    ['user-namespace-descendant', ancestry.verified, ancestry],
    ['observation-stable', stable, renderer.stability],
    ['nnp', renderer.status.NoNewPrivs === '1', renderer.status.NoNewPrivs],
    ['additional-seccomp', additionalSeccomp, renderer.status],
    ['nested-pid', nestedPid, renderer.status.NSpid],
  ];
  for (const kind of ['user', 'pid', 'net']) checks.push(['distinct-' + kind,
    typeof renderer.ns[kind] === 'string' && typeof parent.ns[kind] === 'string'
      && renderer.ns[kind] !== parent.ns[kind], renderer.ns[kind]]);
  return checks;
}
export function sandboxFlagsEnabled(argv) {
  return !argv.some(a => /^--explicitly-allowed-ports(?:=|$)/.test(a))
    && !argv.some(a => /^--(?:no-sandbox|disable-(?:namespace-sandbox|setuid-sandbox|seccomp-filter-sandbox)|single-process|no-zygote)(?:=|$)/.test(a));
}
export function snapshotStability(before, after) {
  const validTime = value => typeof value === 'string' && /^[0-9]+$/.test(value);
  const verified = validTime(before.startTime) && before.startTime === after.startTime
    && validTime(after.startTime) && JSON.stringify(before.status) === JSON.stringify(after.status)
    && JSON.stringify(before.ns) === JSON.stringify(after.ns)
    && typeof before.uidMap === 'string' && before.uidMap === after.uidMap
    && typeof before.gidMap === 'string' && before.gidMap === after.gidMap;
  return { verified, beforeStartTime: before.startTime, afterStartTime: after.startTime,
    reason: verified ? 'PID_START_TIME_CREDENTIALS_MAPS_AND_NAMESPACES_STABLE' : 'MISSING_OR_CHANGED_OBSERVATION' };
}
