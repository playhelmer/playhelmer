import {test} from 'node:test';
import assert from 'node:assert/strict';
import {daemonOptions} from './preflight.mjs';
test('Docker GCP security options accepted',()=>assert.equal(daemonOptions(['name=apparmor,profile=default','name=seccomp,profile=builtin','name=cgroupns']),true));
test('missing, conflicting or unexpected options rejected',()=>{for(const s of [[],['name=seccomp,profile=builtin'],['name=apparmor,profile=unconfined','name=seccomp,profile=builtin'],['name=apparmor','name=apparmor,profile=default','name=seccomp,profile=builtin'],['name=apparmor','name=seccomp,profile=custom'],null])assert.equal(daemonOptions(s),false)});
