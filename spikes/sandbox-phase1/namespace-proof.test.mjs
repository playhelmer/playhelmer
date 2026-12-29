import {test} from 'node:test';
import assert from 'node:assert/strict';
import {collectNamespaceParents, userNamespaceAncestry} from './namespace-proof.mjs';
const proof = rows => userNamespaceAncestry('user:[1]', 'user:[4]', {method:'lsns/NS_GET_PARENT',status:0,rows});
test('direct kernel PNS and multilevel PNS chains prove ancestry', () => {
  assert(proof([{type:'user',ns:4,pns:1}]).verified);
  assert.deepEqual(proof([{type:'user',ns:4,pns:9},{type:'user',ns:9,pns:1}]).chain,['4','9','1']);
});
test('zero, null, missing PNS, cycles and unrelated parent are insufficient', () => {
  for(const rows of [[{type:'user',ns:4,pns:0}],[{type:'user',ns:4,pns:null}],
    [{type:'user',ns:4}],[{type:'user',ns:4,pns:9}],
    [{type:'user',ns:4,pns:9},{type:'user',ns:9,pns:4}]]) assert(!proof(rows).verified);
});
test('conflicts, wrong type and unsafe numeric inode are rejected', () => {
  for(const rows of [[{type:'user',ns:4,pns:1},{type:'user',ns:4,pns:9}],
    [{type:'pid',ns:4,pns:1}],[{type:'user',ns:Number.MAX_SAFE_INTEGER+1,pns:1}]]) assert(!proof(rows).verified);
});
test('lsns uses only readonly kernel-parent columns and selected JSON fields', () => {
  const observation=collectNamespaceParents((path,args,options)=>{
    assert.equal(path,'/usr/bin/lsns');
    assert.deepEqual(args,['--type','user','--tree=parent','--json','--output','NS,PNS,TYPE']);
    assert(!options.env.OPENAI_API_KEY);
    return {status:0,stdout:JSON.stringify({namespaces:[{type:'user',ns:1,pns:0,command:'private-marker',
      children:[{type:'user',ns:4,pns:1}]}]})};
  });
  assert(userNamespaceAncestry('user:[1]','user:[4]',observation).verified);
  assert(!JSON.stringify(observation).includes('private-marker'));
});
test('tree nesting without kernel PNS is never used as proof', () => {
  const o=collectNamespaceParents(()=>({status:0,stdout:JSON.stringify({namespaces:[{type:'user',ns:1,pns:0,
    children:[{type:'user',ns:4}]}]})}));
  assert(!userNamespaceAncestry('user:[1]','user:[4]',o).verified);
});
test('read denial, missing lsns, timeouts, unsupported columns and bad JSON fail closed', () => {
  for (const result of [{status:1,stderr:'private-marker'},{status:null,error:{code:'ENOENT'}},
    {status:null,error:{code:'ETIMEDOUT'}},{status:0,stdout:'invalid JSON'},{status:0,stdout:'{}'}]) {
    const o=collectNamespaceParents(()=>result);
    assert(!userNamespaceAncestry('user:[1]','user:[4]',o).verified);
    assert(!JSON.stringify(o).includes('private-marker'));
  }
});
