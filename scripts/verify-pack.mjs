import { readFileSync, readdirSync, lstatSync, mkdirSync, copyFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, sep, posix } from 'node:path';
import assert from 'node:assert/strict';
import { root, npm, run, temp, artifacts, candidateMode, requireCandidateVisibility, sourceIdentity } from './release-util.mjs';

const manifest=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
const mode=candidateMode();
const source=sourceIdentity();
requireCandidateVisibility(manifest,mode);
assert.equal(manifest.license,'MIT');
assert.match(manifest.version,/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-beta\.(?:0|[1-9]\d*))?$/);
assert.equal(manifest.type,'module');
assert.equal(manifest.main,'./dist/index.js');
assert.equal(manifest.types,'./dist/index.d.ts');
assert.deepEqual(manifest.exports,{
  '.':{types:'./dist/index.d.ts',import:'./dist/index.js',require:'./dist/index.js'},
  './result.schema.json':'./docs/result.schema.json',
});
for(const name of ['dependencies','optionalDependencies','bundledDependencies','bundleDependencies']){
  assert.equal(Object.keys(manifest[name]??{}).length,0,'Unexpected runtime dependency metadata');
}
assert.deepEqual(manifest.peerDependencies,{ws:'^8.18.3'},'Unexpected peer dependencies');
assert.deepEqual(manifest.peerDependenciesMeta,{ws:{optional:true}},'WebSocket peer must remain optional');
for(const name of ['preinstall','install','postinstall','prepare','prepack','postpack','prepublishOnly','publish','postpublish']){
  assert.equal(manifest.scripts?.[name],undefined,'Unexpected lifecycle hook');
}
assert.equal(manifest.publishConfig,undefined,'Do not configure publishing without release approval');

function walk(base,dir=base){
  const files=[];
  for(const entry of readdirSync(dir,{withFileTypes:true})){
    const path=join(dir,entry.name);
    assert.ok(!lstatSync(path).isSymbolicLink(),'Unexpected symlink');
    if(entry.isDirectory())files.push(...walk(base,path));
    else {
      assert.ok(entry.isFile(),'Unexpected non-file artifact');
      files.push(relative(base,path).split(sep).join('/'));
    }
  }
  return files.sort();
}
function hash(bytes,algorithm,encoding='hex'){return createHash(algorithm).update(bytes).digest(encoding);}
const fixed=[
  'package.json','README.md','LICENSE','CHANGELOG.md',
  'docs/result.schema.json','docs/DEVELOPER-GUIDE.md','docs/CORE-CONTRACT.md',
  'docs/GETTING-STARTED.md','docs/ROADMAP.md','docs/PUBLISHING.md','docs/HTTP-HARNESS.md','docs/COMPATIBILITY.md','docs/TESTING.md','docs/POSTGRES.md','docs/OBSERVATION.md','docs/URL-TESTING.md','docs/PROTOCOLS.md','docs/AI-PROVIDER.md',
  'examples/getting-started/app.mjs','examples/getting-started/app.test.mjs','examples/getting-started/demo.mjs',
  'examples/recipes/multi.mjs','examples/recipes/http2.mjs','examples/recipes/provider-simulation.mjs',
  'examples/node-http/demo.mjs','examples/node-http/scenario.mjs','examples/node-http/app.mjs','examples/node-http/quickstart.mjs',
  'examples/express/demo.mjs','examples/express/scenario.mjs','examples/express/quickstart.mjs','examples/provider-status/demo.mjs',
];

const scratch=temp('cancelcontract-pack-');
try{
  npm(['run','build:release']);
  const built=walk(join(root,'dist'));
  assert.ok(built.length>0&&built.every(f=>/\.(?:js|d\.ts)$/.test(f)),'Unexpected compiled files');
  const allowed=[...fixed,...built.map(f=>'dist/'+f)].sort();
  // Every local Markdown link shipped to consumers must resolve inside the tarball.
  const allowedSet=new Set(allowed);
  for(const file of allowed.filter(f=>f.endsWith('.md'))){
    const markdown=readFileSync(join(root,file),'utf8');
    for(const match of markdown.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)){
      const ref=match[1];
      if(/^(?:[a-z]+:|#|\/)/i.test(ref))continue;
      const local=ref.split('#')[0];
      if(local)assert.ok(allowedSet.has(posix.normalize(posix.join(posix.dirname(file),local))),'Unpacked Markdown link in '+file+': '+ref);
    }
  }
  const entries=[];
  for(const id of ['first','second']){
    const dir=join(scratch.path,id);
    mkdirSync(dir);
    const [info]=JSON.parse(npm(['pack','--json','--ignore-scripts','--pack-destination',dir]));
    assert.equal(info.name,manifest.name);
    assert.equal(info.version,manifest.version);
    const filename=manifest.name+'-'+manifest.version+'.tgz';
    assert.equal(info.filename,filename);
    const path=join(dir,filename), bytes=readFileSync(path);
    const integrity='sha512-'+hash(bytes,'sha512','base64');
    assert.equal(info.integrity,integrity);
    assert.equal(info.shasum,hash(bytes,'sha1'));
    assert.equal(info.size,bytes.length);
    assert.ok(info.size<=128*1024&&info.unpackedSize<=512*1024,'Package size budget exceeded');
    assert.deepEqual(info.files.map(f=>f.path).sort(),allowed,'Unexpected npm pack file list');
    const tar=run('tar',['-tzf',path],dir).trim().split(/\r?\n/).sort();
    assert.deepEqual(tar,allowed.map(f=>'package/'+f).sort(),'Tar contents differ from allowlist');
    const details=run('tar',['-tvzf',path],dir).trim().split(/\r?\n/);
    assert.ok(details.every(line=>line.startsWith('-')),'Non-regular tar entry');
    entries.push({path,filename,info,integrity,sha256:hash(bytes,'sha256')});
  }
  assert.equal(entries[0].sha256,entries[1].sha256,'Repeated packs are not reproducible');
  const candidate=entries[0];
  const extracted=join(scratch.path,'extracted');
  mkdirSync(extracted);
  run('tar',['-xzf',candidate.path,'-C',extracted],extracted);
  const contentRoot=join(extracted,'package');
  assert.deepEqual(walk(contentRoot),allowed);
  const suspicious=[
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    /\b(?:ghp_|github_pat_|npm_)[A-Za-z0-9_]{28,}\b/,
    /\bAKIA[A-Z0-9]{16}\b/,
    /\bsk-[A-Za-z0-9_-]{24,}\b/,
    /[CD]:\\(?:Users|Programming)\\/i,
  ];
  for(const file of allowed){
    const text=readFileSync(join(contentRoot,file),'utf8');
    assert.ok(!suspicious.some(pattern=>pattern.test(text)),'Sensitive pattern in '+file);
    if(file.startsWith('dist/')&&file.endsWith('.js'))assert.ok(!text.includes('sourceMappingURL='),'Unexpected source map reference');
  }
  const installed=JSON.parse(readFileSync(join(contentRoot,'package.json'),'utf8'));
  requireCandidateVisibility(installed,mode);
  assert.deepEqual(installed.exports,manifest.exports);
  assert.ok(allowed.includes('dist/index.js')&&allowed.includes('dist/index.d.ts'));
  const summary={
    name:manifest.name,version:manifest.version,private:mode.private,license:manifest.license,
    filename:candidate.filename,sha256:candidate.sha256,integrity:candidate.integrity,compressedBytes:candidate.info.size,
    unpackedBytes:candidate.info.unpackedSize,fileCount:allowed.length,reproducible:true,
    runtimeDependencies:0,optionalPeers:['ws'],...source,files:allowed,
  };
  const out=artifacts(mode.publishable);
  copyFileSync(candidate.path,join(out,candidate.filename));
  writeFileSync(join(out,'manifest.json'),JSON.stringify(summary,null,2)+'\n');
  console.log(JSON.stringify(summary,null,2));
}finally{scratch.dispose();}
