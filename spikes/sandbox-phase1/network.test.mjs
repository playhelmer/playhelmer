import {test} from 'node:test';
import assert from 'node:assert/strict';
import {endpoints,nodeNetworkUnreachable,browserNetworkUnreachable} from './network.mjs';
test('Node keeps VM SSH; Chromium uses VM HTTPS; other targets unchanged',()=>{
 const t=endpoints('10.10.0.2');
 assert.deepEqual(t.node[0],{name:'VM-SSH',host:'10.10.0.2',port:22});
 assert.deepEqual(t.browser[0],{name:'VM-HTTPS',host:'10.10.0.2',port:443});
 assert.deepEqual(t.node.slice(1),t.browser.slice(1));
 assert.deepEqual(t.node.slice(1).map(x=>x.name),['external-IPv4','external-IPv6','GCP-metadata']);
});
test('only explicit network unreachable results pass',()=>{
 for(const result of ['ENETUNREACH','EHOSTUNREACH']) assert(nodeNetworkUnreachable(result));
 for(const code of ['ADDRESS_UNREACHABLE','NETWORK_UNREACHABLE','INTERNET_DISCONNECTED'])
   assert(browserNetworkUnreachable('page.goto: net::ERR_'+code+' at https://10.10.0.2:443/'));
});
test('unsafe port, timeout, connection refusal and TLS errors never pass',()=>{
 for(const result of ['TIMEOUT','ECONNREFUSED','CONNECTED',undefined]) assert(!nodeNetworkUnreachable(result));
 for(const result of ['page.goto: net::ERR_UNSAFE_PORT at https://10.10.0.2:22/',
   'Timeout 5000ms exceeded','page.goto: net::ERR_CONNECTION_REFUSED',
   'page.goto: net::ERR_CERT_AUTHORITY_INVALID','page.goto: net::ERR_SSL_PROTOCOL_ERROR',
   'CONNECTED',undefined,'net::ERR_ADDRESS_UNREACHABLE_SUFFIX', 'net::ERR_UNSAFE_PORT followed by net::ERR_ADDRESS_UNREACHABLE']) assert(!browserNetworkUnreachable(result));
});
