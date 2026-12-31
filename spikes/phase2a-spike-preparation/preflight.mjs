#!/usr/bin/env node
// Read-only inventory. Never creates a container or changes host configuration.
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {release, arch, platform} from 'node:os';
import {pathToFileURL} from 'node:url';

export function daemonOptions(value) {
  if (!Array.isArray(value)) return false;
  const aa = value.filter(x => typeof x === 'string' && x.split(',')[0] === 'name=apparmor');
  return aa.length === 1 && ['name=apparmor','name=apparmor,profile=default'].includes(aa[0])
    && value.includes('name=seccomp,profile=builtin');
}
export function sha256(path) {return createHash('sha256').update(readFileSync(path)).digest('hex');}
export function shellPaths(root, depth=0) {
  if (depth > 4) return [];
  return readdirSync(root, {withFileTypes:true}).flatMap(e => {
    const p=join(root,e.name);
    if (e.isSymbolicLink()) return [];
    if (e.isDirectory()) return shellPaths(p,depth+1);
    return e.isFile() && ['headless_shell','chrome-headless-shell'].includes(e.name) ? [p] : [];
  });
}
function command(cmd,args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('DOCKER_')));
  const r=spawnSync(cmd,args,{encoding:'utf8',timeout:15000,maxBuffer:1024*1024,env});
  if (r.error || r.status!==0) throw Error(`${cmd} read failed`);
  return r.stdout.trim();
}
export function main(args=process.argv.slice(2)) {
  const {values}=parseArgs({args,options:{repo:{type:'string'},image:{type:'string'},deps:{type:'string'},browsers:{type:'string'}}});
  if (['repo','image','deps','browsers'].some(k=>!values[k])) throw Error('Required: --repo --image --deps --browsers');
  const results=[];
  const test=(name,fn)=>{try {const {ok,actual}=fn();results.push({name,ok:Boolean(ok),actual});} catch(e){results.push({name,ok:false,actual:`unavailable: ${e.code??e.message}`});}};
  const expected={baseline:'6416b47770785a41ac59073cdc77d9fe98517df2799dc83ef207e622de3053f6',candidate:'4dc81c0d5fd1e5fa16309c06877b5742d1dbff6f74f142966d017e502ad39af0',browser:'f97d08df3502f909fdcaec1d608ae12b3e0e9b461aa9414e6335a43aa1c764ad'};
  const repo=resolve(values.repo);
  test('node-24',()=>({ok:process.versions.node.split('.')[0]==='24',actual:process.version}));
  test('host-kernel-architecture',()=>({ok:platform()==='linux'&&arch()==='x64'&&release()==='7.0.0-1022-gcp',actual:{os:platform(),arch:arch(),kernel:release()}}));
  test('git-revision',()=>{const head=command('git',['-C',repo,'rev-parse','HEAD']);return {ok:/^[a-f0-9]{40}$/.test(head),actual:head};});
  test('git-dirty-status',()=>{const dirty=command('git',['-C',repo,'status','--porcelain']);return {ok:true,actual:dirty?'dirty — review before testing':'clean'};});
  for (const [key,file] of [['baseline','docker-29.10.2-default.json'],['candidate','candidate.json']]) test('seccomp-'+key,()=>{const actual=sha256(join(repo,'spikes/sandbox-phase1/seccomp',file));return {ok:actual===expected[key],actual};});
  test('docker-server',()=>{const data=JSON.parse(command('docker',['--host=unix:///var/run/docker.sock','version','--format','{{json .Server}}'])); const commit=data.GitCommit??'';return {ok:data.Version==='29.10.2'&&data.Os==='linux'&&data.Arch==='amd64'&&commit.length>=7&&'d47b4722349508a1cdad9fe684a649feedec33de'.startsWith(commit),actual:{version:data.Version,commit,os:data.Os,arch:data.Arch}};});
  test('daemon-security-options',()=>{const d=JSON.parse(command('docker',['--host=unix:///var/run/docker.sock','info','--format','{{json .SecurityOptions}}']));return {ok:daemonOptions(d),actual:d};});
  test('local-image',()=>{const id=command('docker',['--host=unix:///var/run/docker.sock','image','inspect','--format','{{.Id}} {{.Os}} {{.Architecture}}',values.image]);return {ok:/^sha256:[a-f0-9]{64} linux amd64$/.test(id),actual:id};});
  test('playwright-version',()=>{const d=JSON.parse(readFileSync(join(values.deps,'playwright-core/package.json'),'utf8'));return {ok:d.version==='1.66.1',actual:d.version};});
  test('browser-headless-shell',()=>{const root=join(values.browsers,'chromium_headless_shell-1260');const paths=shellPaths(root); if(paths.length!==1)return {ok:false,actual:{count:paths.length}}; const sha=sha256(paths[0]); return {ok:sha===expected.browser,actual:{count:paths.length,sha256:sha,executable:statSync(paths[0]).mode.toString(8)}};});
  const passed=results.every(x=>x.ok); console.log(JSON.stringify({scope:'read-only-preflight-not-gcp-validation',result:passed?'PASS':'FAIL_OR_INSUFFICIENT_EVIDENCE',results},null,2));return passed?0:1;
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){try {process.exitCode=main();} catch(e){console.error('STOP:',e.message);process.exitCode=1;}}
