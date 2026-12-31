import test from 'node:test';
import assert from 'node:assert/strict';
import { candidateMode, requireCandidateVisibility, releaseCheckMode } from '../../scripts/release-util.mjs';

test('release verification defaults to private and rejects publishable manifests',()=>{
  const mode=candidateMode([]);
  assert.deepEqual(mode,{private:true,publishable:false});
  assert.doesNotThrow(()=>requireCandidateVisibility({private:true},mode));
  assert.throws(()=>requireCandidateVisibility({private:false},mode),/visibility/);
  assert.throws(()=>requireCandidateVisibility({},mode),/visibility/);
});
test('explicit publishable verification is a distinct mode and requires private:false',()=>{
  const mode=candidateMode(['--publishable-candidate']);
  assert.deepEqual(mode,{private:false,publishable:true});
  assert.doesNotThrow(()=>requireCandidateVisibility({private:false},mode));
  assert.throws(()=>requireCandidateVisibility({private:true},mode),/visibility/);
});
test('release mode fails closed on ambiguous arguments',()=>{
  assert.throws(()=>candidateMode(['--publishable']),/Unknown/);
  assert.throws(()=>candidateMode(['--publishable-candidate','--publishable-candidate']),/Unknown/);
});

test('release check defaults to dry-run; CI artifact-only mode is explicit',()=>{
  assert.equal(releaseCheckMode([]),'dry-run');
  assert.equal(releaseCheckMode(['--artifact-only']),'artifact-only');
  assert.throws(()=>releaseCheckMode(['--skip-checks']),/Unknown/);
  assert.throws(()=>releaseCheckMode(['--artifact-only','--artifact-only']),/Unknown/);
});
