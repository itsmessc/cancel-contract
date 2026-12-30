import { existsSync, lstatSync, realpathSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=realpathSync(fileURLToPath(new URL('../',import.meta.url)));
const dist=join(root,'dist');
if(existsSync(dist)){
  const info=lstatSync(dist);
  if(info.isSymbolicLink()||!info.isDirectory()||dirname(realpathSync(dist))!==root||realpathSync(dist)!==dist){
    throw new Error('Refusing to clean an unexpected build output path');
  }
  rmSync(dist,{recursive:true,force:true});
}
