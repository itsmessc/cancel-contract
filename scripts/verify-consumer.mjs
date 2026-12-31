import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, copyFileSync, realpathSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { root, npm, run, temp, artifacts, isolatedConfig, candidateMode, requireCandidateVisibility } from './release-util.mjs';

const mode=candidateMode();
const out=artifacts(mode.publishable);
const manifest=JSON.parse(readFileSync(join(out,'manifest.json'),'utf8'));
const release=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
const file=join(out,manifest.filename);
const bytes=readFileSync(file);
assert.equal(manifest.version,release.version);
requireCandidateVisibility(manifest,mode);requireCandidateVisibility(release,mode);
assert.equal(createHash('sha256').update(bytes).digest('hex'),manifest.sha256);
assert.equal('sha512-'+createHash('sha512').update(bytes).digest('base64'),manifest.integrity);
const scratch=temp('cancelcontract-consumer-');
try{
  const cwd=scratch.path;
  assert.ok(!realpathSync(cwd).startsWith(root),'Consumer must be unrelated to workspace');
  writeFileSync(join(cwd,'package.json'),JSON.stringify({name:'cancelcontract-clean-consumer',version:'0.0.0',private:true,type:'module'},null,2)+'\n');
  const env={...isolatedConfig(cwd),CANCELCONTRACT_EXPECT_VERSION:manifest.version,CANCELCONTRACT_EXPECT_PRIVATE:String(mode.private)};
  const npmOptions={env};
  for(const name of ['smoke.test.mjs','simple.test.mjs','expanded.test.mjs','commonjs.test.cjs','express.test.mjs','types.ts','commonjs.cts','tsconfig.json'])copyFileSync(join(root,'tests/consumer',name),join(cwd,name));
  console.log('Packed consumer: '+process.version+' '+process.platform+' sha256='+manifest.sha256);
  console.log(npm(['install','--offline','--ignore-scripts','--no-audit','--no-fund','--save-exact',file],cwd,npmOptions).trim());
  const installed=join(cwd,'node_modules','cancel-contract');
  const lock=()=>JSON.parse(readFileSync(join(cwd,'package-lock.json'),'utf8'));
  assert.equal(lock().packages['node_modules/cancel-contract'].integrity,manifest.integrity);
  const before=JSON.parse(npm(['ls','--omit=dev','--all','--json'],cwd,npmOptions));
  assert.deepEqual(Object.keys(before.dependencies??{}),['cancel-contract']);
  const initialPeers=before.dependencies['cancel-contract'].dependencies??{};
  assert.ok(Object.keys(initialPeers).every(k=>k==='ws'),'Unexpected runtime dependency');
  // npm ls can show an uninstalled optional peer as an empty object.
  assert.deepEqual(initialPeers.ws??{},{});
  const fromInstalled=createRequire(join(installed,'dist','index.js'));
  assert.throws(()=>fromInstalled.resolve('ws'),e=>e.code==='MODULE_NOT_FOUND');
  console.log(run(process.execPath,['--test','smoke.test.mjs','simple.test.mjs','expanded.test.mjs','commonjs.test.cjs'],cwd,{env}).trim());
  // Run the exact beginner guide files in the clean consumer, not the workspace.
  const beginner=join(cwd,'getting-started');
  mkdirSync(beginner);
  for(const name of ['app.mjs','app.test.mjs','demo.mjs']){
    copyFileSync(join(installed,'examples','getting-started',name),join(beginner,name));
  }
  console.log(run(process.execPath,['--test',join(beginner,'app.test.mjs')],cwd,{env}).trim());
  for(const broken of [false,true]){
    const p=spawnSync(process.execPath,[join(beginner,'demo.mjs'),...(broken?['--broken']:[])],{cwd,env,encoding:'utf8',timeout:15000});
    if(p.error)throw p.error;
    const output=(p.stdout??'')+(p.stderr??'');
    assert.equal(p.status,broken?1:0,output);
    assert.ok(output.includes(broken?'CONTRACT_VIOLATION':'PASS')&&output.includes('servers=0, sockets=0, exchanges=0, timers=0'),output);
  }
  const nodeTypes=process.versions.node.startsWith('22.')?'22.20.8':'24.19.5';
  console.log(npm(['install','--ignore-scripts','--no-audit','--no-fund','--save-dev','--save-exact',
    'typescript@5.9.3','@types/node@'+nodeTypes,'express@5.3.0','vitest@5.1.2','ajv@8.21.0'],cwd,npmOptions).trim());
  assert.equal(lock().packages['node_modules/cancel-contract'].integrity,manifest.integrity);
  run(process.execPath,[join(cwd,'node_modules','typescript','bin','tsc'),'-p','tsconfig.json'],cwd,{env});
  console.log('Packed consumer ESM and CommonJS declarations passed (TypeScript 5.9.3 / @types/node '+nodeTypes+')');
  console.log(run(process.execPath,[join(cwd,'node_modules','vitest','vitest.mjs'),'run','express.test.mjs','--environment','node'],cwd,{env}).trim());
  for(const example of ['node-http','express']){
    for(const demo of ['demo.mjs','quickstart.mjs'])for(const broken of [false,true]){
      const p=spawnSync(process.execPath,[join(installed,'examples',example,demo),...(broken?['--broken','--stream']:[])],{cwd,env,encoding:'utf8',timeout:15000});
      if(p.error)throw p.error;
      const output=(p.stdout??'')+(p.stderr??'');
      const expected=broken?'CONTRACT_VIOLATION':'PASS';
      assert.equal(p.status,broken?1:0,output);
      assert.ok(output.includes(expected)&&output.includes('servers=0, sockets=0, exchanges=0, timers=0'),output);
      console.log('Installed '+example+'/'+demo+' '+expected+' exit '+p.status);
    }
  }
  for(const recipe of ['multi','http2','provider-simulation'])for(const broken of [false,true]){
    const p=spawnSync(process.execPath,[join(installed,'examples','recipes',recipe+'.mjs'),...(broken?['--broken']:[])],{cwd,env,encoding:'utf8',timeout:20000});
    if(p.error)throw p.error;
    const output=(p.stdout??'')+(p.stderr??'');
    assert.equal(p.status,broken?1:0,output);
    assert.ok(output.includes(broken?'CONTRACT_VIOLATION':'PASS'),output);
    console.log('Installed recipe '+recipe+' '+(broken?'CONTRACT_VIOLATION':'PASS'));
  }
  for(const broken of [false,true]){
    const p=spawnSync(process.execPath,[join(installed,'examples','provider-status','demo.mjs'),...(broken?['--broken']:[])],{cwd,env,encoding:'utf8',timeout:15000});
    if(p.error)throw p.error;
    const output=(p.stdout??'')+(p.stderr??'');
    const expected=broken?'CONTRACT_VIOLATION':'PASS';
    assert.equal(p.status,broken?1:0,output);
    assert.ok(output.includes(expected)&&output.includes('servers=0, sockets=0, exchanges=0, timers=0'),output);
    console.log('Installed provider-status '+expected+' exit '+p.status);
  }
  const tree=JSON.parse(npm(['ls','--omit=dev','--all','--json'],cwd,npmOptions));
  assert.deepEqual(Object.keys(tree.dependencies??{}),['cancel-contract']);
  const peers=tree.dependencies['cancel-contract'].dependencies??{};
  assert.ok(Object.keys(peers).every(k=>k==='ws'),'Unexpected runtime dependency');
  console.log('Runtime dependency tree: no mandatory dependencies; ws is optional');
  console.log(npm(['audit','--audit-level=low','--json'],cwd,npmOptions).trim());
  console.log('Packed consumer verification PASS');
}finally{scratch.dispose();}
