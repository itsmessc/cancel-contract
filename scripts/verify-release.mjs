import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { root, npm, artifacts, sourceIdentity, requireReleaseSource, releaseCheckMode } from './release-util.mjs';

const mode=releaseCheckMode();
const pkg=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
assert.equal(pkg.name,'cancel-contract');
assert.equal(pkg.private,false,'Package must be explicitly public');
assert.match(pkg.version,/^\d+\.\d+\.\d+$/,'Release must be a stable version');
const out=artifacts(true);
const manifest=JSON.parse(readFileSync(join(out,'manifest.json'),'utf8'));
requireReleaseSource(manifest,sourceIdentity());
assert.equal(manifest.name,pkg.name);
assert.equal(manifest.version,pkg.version);
assert.equal(manifest.filename,pkg.name+'-'+pkg.version+'.tgz');
const file=join(out,manifest.filename), bytes=readFileSync(file);
assert.equal(createHash('sha256').update(bytes).digest('hex'),manifest.sha256,'SHA-256 mismatch');
assert.equal('sha512-'+createHash('sha512').update(bytes).digest('base64'),manifest.integrity,'Integrity mismatch');
// CI validates the artifact without attempting to publish an already released version.
// The default maintainer check still performs a publish dry-run; no path publishes.
if(mode==='dry-run'){
  npm(['publish',file,'--dry-run','--tag','latest','--access','public','--ignore-scripts','--registry=https://registry.npmjs.org/']);
}
console.log('Release '+mode+' PASS: '+pkg.name+'@'+pkg.version+' source='+manifest.sourceCommit+' sha256='+manifest.sha256);
