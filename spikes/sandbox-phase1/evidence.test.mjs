import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capsZero, capability, rendererChecks, sandboxFlagsEnabled, snapshotStability, REVIEWED_KERNEL } from './evidence.mjs';
const zero = '0000000000000000';
const parent = {startTime: '100', status: {Uid: '1002 1002 1002 1002', Gid: '1003 1003 1003 1003',
  NSpid: '12', Seccomp: '2', Seccomp_filters: '1', NoNewPrivs: '1',
  CapPrm: zero, CapEff: zero, CapInh: zero, CapBnd: zero, CapAmb: zero},
  uidMap: '0 0 4294967295', gidMap: '0 0 4294967295', ns: {user: 'user:[1]', pid: 'pid:[2]', net: 'net:[3]'}};
const renderer = {startTime: '200', status: {...parent.status, NSpid: '42 7 1', Seccomp_filters: '2',
  CapBnd: REVIEWED_KERNEL.fullBoundingMask}, uidMap: '1002 1002 1', gidMap: '1003 1003 1',
  ns: {user: 'user:[4]', pid: 'pid:[5]', net: 'net:[6]'}, stability: {verified: true}};
const observations = { kernel: {...REVIEWED_KERNEL, build: 'Linux version 7.0.0-1022-gcp (test fixture)'}, namespaceParents: {method: 'lsns/NS_GET_PARENT', status: 0,
  rows: [{type: 'user', ns: 4, pns: 9}, {type: 'user', ns: 9, pns: 1}, {type: 'user', ns: 1, pns: 0}]}};
const passes = (r = renderer, p = parent, o = observations) => rendererChecks(r, p, o).every(([, ok]) => ok);
test('complete nonzero renderer Bnd evidence passes only conditional exception', () => {
  assert(passes());
  assert(rendererChecks(renderer, parent, observations).find(([name]) => name === 'bounding-set')[2].conditionalExceptionSatisfied);
});
test('zero renderer Bnd with complete evidence remains accepted', () => {
  assert(passes({...renderer, status: {...renderer.status, CapBnd: zero}}));
});
for (const field of ['CapPrm', 'CapEff', 'CapInh', 'CapAmb', 'CapBnd']) {
  test('outer ' + field + ' must be zero even for valid renderer full Bnd', () => {
    const p = {...parent, status: {...parent.status, [field]: '0000000000000001'}};
    assert(!capsZero(p));
    assert(!passes(renderer, p));
  });
  test('missing outer ' + field + ' is rejected', () => {
    const p = structuredClone(parent); delete p.status[field];
    assert(!capsZero(p)); assert(!passes(renderer, p));
  });
}
for (const field of ['CapPrm', 'CapEff', 'CapInh', 'CapAmb']) {
  test('renderer ' + field + ' nonzero or missing rejects full Bnd exception', () => {
    for (const value of ['0000000000000001', undefined]) {
      assert(!passes({...renderer, status: {...renderer.status, [field]: value}}));
    }
  });
}
test('unknown, partial, malformed and missing renderer Bnd masks rejected', () => {
  for (const value of ['000003ffffffffff', '000000ffffffffff', 'ffffffffffffffff', '', '0', 'not-hex', undefined]) {
    assert(!passes({...renderer, status: {...renderer.status, CapBnd: value}}));
  }
  assert.equal(capability(REVIEWED_KERNEL.fullBoundingMask), (1n << 41n) - 1n);
});
test('kernel release, cap_last_cap, platform and architecture are pinned', () => {
  for (const [key, value] of [['release', '7.0.0-1023-gcp'], ['capLastCap', 41], ['capLastCap', undefined],
    ['arch', 'arm64'], ['platform', 'other'], ['build', undefined]]) {
    assert(!passes(renderer, parent, {...observations, kernel: {...observations.kernel, [key]: value}}));
  }
  assert(!passes(renderer, parent, {...observations, kernel: undefined}));
});
test('UID and GID maps must each be one nonroot identity mapping', () => {
  for (const [key, bad] of [['uidMap', '0 1002 1'], ['uidMap', '1002 1002 2'], ['uidMap', '1002 0 1'],
    ['uidMap', '1002 1002 1\n2000 2000 1'], ['gidMap', '1003 1003 2'], ['gidMap', undefined]]) {
    assert(!passes({...renderer, [key]: bad}));
  }
  assert(!passes({...renderer, status: {...renderer.status, Uid: '0 0 0 0'}}));
  assert(!passes({...renderer, status: {...renderer.status, Gid: undefined}}));
});
test('different inode or process lineage alone cannot prove namespace ancestry', () => {
  assert(!passes(renderer, parent, {...observations, namespaceParents: undefined}));
  assert(!passes(renderer, parent, {...observations, namespaceParents: {verified: true, method: 'PPid', status: 0, rows: []}}));
  assert(!passes(renderer, parent, {...observations, namespaceParents: {...observations.namespaceParents,
    rows: [{type: 'user', ns: 4, pns: 0}]}}));
});
test('Docker Seccomp alone and NNP=0 are insufficient', () => {
  assert(!passes({...renderer, status: {...renderer.status, Seccomp_filters: '1'}}));
  assert(!passes({...renderer, status: {...renderer.status, NoNewPrivs: '0'}}));
});
test('missing namespace access, nested PID, or stable observation is insufficient', () => {
  for (const kind of ['user', 'pid', 'net']) assert(!passes({...renderer, ns: {...renderer.ns, [kind]: {unavailable: 'EACCES'}}}));
  assert(!passes({...renderer, ns: parent.ns}));
  assert(!passes({...renderer, status: {...renderer.status, NSpid: '42'}}));
  assert(!passes({...renderer, stability: undefined}));
  assert(!passes({...renderer, stability: {verified: false}}));
});
test('PID reuse or changes to credentials, maps or namespace invalidate observation', () => {
  assert(snapshotStability(renderer, structuredClone(renderer)).verified);
  for (const changed of [{...renderer, startTime: '201'}, {...renderer, startTime: undefined},
    {...renderer, status: {...renderer.status, CapInh: '0000000000000001'}},
    {...renderer, uidMap: '0 1002 1'}, {...renderer, gidMap: undefined}, {...renderer, ns: parent.ns}]) {
    assert(!snapshotStability(renderer, changed).verified);
  }
});
test('sandbox disabling flags remain rejected; no port whitelist override is introduced', () => {
  for (const f of ['--no-sandbox', '--disable-namespace-sandbox', '--disable-seccomp-filter-sandbox=1', '--single-process', '--explicitly-allowed-ports=22']) {
    assert(!sandboxFlagsEnabled(['/opt/headless_shell', f]));
  }
  assert(sandboxFlagsEnabled(['/opt/headless_shell', '--headless']));
});
