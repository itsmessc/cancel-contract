import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, realpathSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
export const root=realpathSync(fileURLToPath(new URL('../',import.meta.url)));

export function run(command,args,cwd=root,options={}){
  const result=spawnSync(command,args,{cwd,encoding:'utf8',timeout:240000,maxBuffer:8*1024*1024,...options});
  if(result.error)throw new Error('Release command failed: '+basename(command));
  if(result.status!==0)throw new Error('Release command failed: '+basename(command)+' (exit '+result.status+')\n'+(result.stdout??'')+(result.stderr??''));
  return result.stdout??'';
}
export function npm(args,cwd=root,options={}){
  const cli=process.env.npm_execpath;
  if(!cli||!/npm-cli\.js$/i.test(cli))throw new Error('Run this check using npm run');
  return run(process.execPath,[cli,...args],cwd,options);
}
export function temp(prefix){
  const parent=realpathSync(tmpdir());
  const path=mkdtempSync(join(parent,prefix));
  return {path,dispose(){
    if(!existsSync(path))return;
    if(lstatSync(path).isSymbolicLink()||dirname(realpathSync(path))!==parent||realpathSync(path)!==path||!basename(path).startsWith(prefix)){
      throw new Error('Unexpected release temp path');
    }
    rmSync(path,{recursive:true,force:true});
  }};
}
/** Identify the exact source tree used to build an artifact. */
export function sourceIdentity(){
  const sourceCommit=run('git',['rev-parse','HEAD']).trim();
  if(!/^[0-9a-f]{40}$/.test(sourceCommit))throw new Error('Invalid Git commit');
  const sourceDirty=run('git',['status','--porcelain','--untracked-files=normal']).trim().length!==0;
  return Object.freeze({sourceCommit,sourceDirty});
}
export function requireReleaseSource(manifest,current){
  if(current.sourceDirty!==false||manifest.sourceDirty!==false||
      !/^[0-9a-f]{40}$/.test(current.sourceCommit??'')||manifest.sourceCommit!==current.sourceCommit){
    throw new Error('Release requires a clean matching Git commit; rebuild the artifact after committing changes');
  }
}
export function candidateMode(args=process.argv.slice(2)){
  if(args.length===0)return Object.freeze({private:true,publishable:false});
  if(args.length===1&&args[0]==='--publishable-candidate')return Object.freeze({private:false,publishable:true});
  throw new Error('Unknown release verification option');
}
export function requireCandidateVisibility(manifest,mode){
  if(manifest.private!==mode.private)throw new Error('Candidate visibility disagrees with explicit verification mode');
}
export function artifacts(publishable=false){
  const path=publishable?join(root,'artifacts','publishable'):join(root,'artifacts');
  mkdirSync(path,{recursive:true});
  if(lstatSync(path).isSymbolicLink()||realpathSync(path)!==path)throw new Error('Unexpected artifact output path');
  return path;
}
export function isolatedConfig(cwd){
  const path=join(cwd,'.npmrc');
  writeFileSync(path,'registry=https://registry.npmjs.org/\nignore-scripts=true\n');
  return {...process.env,npm_config_userconfig:path,npm_config_registry:'https://registry.npmjs.org/',npm_config_ignore_scripts:'true'};
}

/** CI checks the artifact; maintainers additionally dry-run before an unpublished release. */
export function releaseCheckMode(args=process.argv.slice(2)){
  if(args.length===0)return 'dry-run';
  if(args.length===1&&args[0]==='--artifact-only')return 'artifact-only';
  throw new Error('Unknown release check option');
}
