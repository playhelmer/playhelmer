import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rendererChecks, sandboxFlagsEnabled } from './evidence.mjs';
const parent = {status: {NSpid: '12', Seccomp: '2', Seccomp_filters: '1'},
  uidMap: '0 0 4294967295', ns: {user: 'user:[1]', pid: 'pid:[2]', net: 'net:[3]'}};
const renderer = {status: {NSpid: '42 7', Seccomp: '2', Seccomp_filters: '2', NoNewPrivs: '1',
  CapPrm: '0000', CapEff: '0000', CapBnd: '0000', CapAmb: '0000'},
  uidMap: '0 1002 1', ns: {user: 'user:[4]', pid: 'pid:[5]', net: 'net:[6]'}};
const passes = r => rendererChecks(r, parent).every(([, ok]) => ok);
test('complete renderer evidence passes', () => assert(passes(renderer)));
test('Docker Seccomp alone is insufficient', () => {
  assert(!passes({...renderer, status: {...renderer.status, Seccomp_filters: '1'}}));
});
test('namespace read denial is insufficient evidence', () => {
  for (const k of ['user', 'pid', 'net']) assert(!passes({...renderer, ns: {...renderer.ns, [k]: {unavailable: 'EACCES'}}}));
});
test('outer namespaces or missing maps cannot masquerade as Chromium sandbox', () => {
  assert(!passes({...renderer, ns: parent.ns}));
  assert(!passes({...renderer, uidMap: parent.uidMap}));
  assert(!passes({...renderer, uidMap: {unavailable: 'EACCES'}}));
});
test('capability gain and missing nested PID are rejected', () => {
  assert(!passes({...renderer, status: {...renderer.status, CapEff: '0001'}}));
  assert(!passes({...renderer, status: {...renderer.status, NSpid: '42'}}));
});
test('disabling flags, including explicit values, are rejected', () => {
  for (const f of ['--no-sandbox', '--disable-namespace-sandbox', '--disable-seccomp-filter-sandbox=1', '--single-process']) {
    assert(!sandboxFlagsEnabled(['/opt/headless_shell', f]));
  }
  assert(sandboxFlagsEnabled(['/opt/headless_shell', '--headless']));
});
