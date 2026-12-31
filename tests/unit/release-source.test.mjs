import { requireReleaseSource } from '../../scripts/release-util.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

test('release gate requires a clean matching source commit',()=>{
  const source={sourceCommit:'a'.repeat(40),sourceDirty:false};
  assert.doesNotThrow(()=>requireReleaseSource(source,source));
  for(const invalid of [
    {...source,sourceDirty:true},
    {...source,sourceCommit:'b'.repeat(40)},
    {...source,sourceCommit:'not-a-commit'},
    {...source,sourceDirty:undefined},
  ])assert.throws(()=>requireReleaseSource(invalid,source),/clean matching Git commit/);
  assert.throws(()=>requireReleaseSource(source,{...source,sourceDirty:true}),/clean matching Git commit/);
});
