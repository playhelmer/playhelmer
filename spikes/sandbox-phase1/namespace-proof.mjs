// util-linux lsnsのPNSはNS_GET_PARENT ioctl由来。表示上のtree/プロセス系譜から推測しない。
import { spawnSync } from 'node:child_process';
export function namespaceId(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) return null;
  return BigInt(value).toString();
}
function userId(link) {
  return typeof link === 'string' ? namespaceId(/^user:\[([0-9]+)\]$/.exec(link)?.[1]) : null;
}
function flatten(rows) {
  if (!Array.isArray(rows)) throw Error('Missing namespace rows');
  return rows.flatMap(row => {
    if (!row || typeof row !== 'object') throw Error('Invalid namespace row');
    return [{ ns: row.ns, pns: row.pns, type: row.type }, ...('children' in row ? flatten(row.children) : [])];
  });
}
export function collectNamespaceParents(execute = spawnSync) {
  const method = 'lsns/NS_GET_PARENT';
  const result = execute('/usr/bin/lsns', ['--type', 'user', '--tree=parent', '--json', '--output', 'NS,PNS,TYPE'],
    { encoding: 'utf8', timeout: 5000, maxBuffer: 1024 * 1024,
      env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
  if (result.error || result.status !== 0 || result.signal) return { method, status: result.status ?? null,
    unavailable: result.error?.code ?? result.signal ?? 'LSNS_FAILED' };
  try { return { method, status: 0, rows: flatten(JSON.parse(result.stdout).namespaces) }; }
  catch { return { method, status: 0, unavailable: 'INVALID_LSNS_JSON' }; }
}
export function userNamespaceAncestry(outerLink, rendererLink, observation) {
  const outer = userId(outerLink), renderer = userId(rendererLink), chain = [];
  const fail = reason => ({ verified: false, reason, outer, renderer, chain });
  if (!outer || !renderer || outer === renderer) return fail('INVALID_OR_SAME_USER_NAMESPACE');
  if (observation?.method !== 'lsns/NS_GET_PARENT' || observation.status !== 0 || !Array.isArray(observation.rows)
      || observation.unavailable) return fail('NO_KERNEL_PARENT_OBSERVATION');
  const parents = new Map();
  for (const row of observation.rows) {
    const ns = namespaceId(row.ns);
    const parent = namespaceId(row.pns);
    if (row.type !== 'user' || !ns) return fail('INVALID_PARENT_ROW');
    // PNS=0/null/unknown is not a parent edge and can never complete a proof.
    if (parents.has(ns) && parents.get(ns) !== parent) return fail('CONFLICTING_PARENT_ROWS');
    parents.set(ns, parent);
  }
  let current = renderer;
  for (let depth = 0; depth < 64; depth++) {
    if (chain.includes(current)) return fail('PARENT_CYCLE');
    chain.push(current);
    if (current === outer) return { verified: true, method: observation.method, outer, renderer, chain };
    if (!parents.get(current)) return fail('MISSING_KERNEL_PARENT_EDGE');
    current = parents.get(current);
  }
  return fail('EXCESSIVE_PARENT_DEPTH');
}
