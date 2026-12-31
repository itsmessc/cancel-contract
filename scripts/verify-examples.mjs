import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
for(const example of ['node-http','express']){
  for(const demo of ['demo.mjs','quickstart.mjs'])for(const broken of [false,true]){
    const args=['examples/'+example+'/'+demo,...(broken?['--broken','--stream']:[])];
    const result=spawnSync(process.execPath,args,{cwd:root,encoding:'utf8',timeout:10000});
    if(result.error)throw result.error;
    const output=(result.stdout??'')+(result.stderr??'');
    const expected=broken?'CONTRACT_VIOLATION':'PASS';
    if(result.status!==(broken?1:0)||!output.includes(expected)||!output.includes('servers=0, sockets=0, exchanges=0, timers=0')){
      throw new Error('Example verification failed: '+example+' '+expected+'\n'+output);
    }
    console.log(example+'/'+demo+' '+expected+' exit '+result.status);
  }
}
for(const broken of [false,true]){
  const result=spawnSync(process.execPath,['examples/getting-started/demo.mjs',...(broken?['--broken']:[])],{cwd:root,encoding:'utf8',timeout:15000});
  if(result.error)throw result.error;
  const output=(result.stdout??'')+(result.stderr??'');
  const expected=broken?'CONTRACT_VIOLATION':'PASS';
  if(result.status!==(broken?1:0)||!output.includes(expected)||!output.includes('servers=0, sockets=0, exchanges=0, timers=0'))throw new Error('Beginner example verification failed: '+output);
  console.log('getting-started '+expected+' exit '+result.status);
}
for(const recipe of ['multi','http2','provider-simulation']){
  for(const broken of [false,true]){
    const result=spawnSync(process.execPath,['examples/recipes/'+recipe+'.mjs',...(broken?['--broken']:[])],{cwd:root,encoding:'utf8',timeout:20000});
    if(result.error)throw result.error;
    const output=(result.stdout??'')+(result.stderr??'');
    const expected=broken?'CONTRACT_VIOLATION':'PASS';
    if(result.status!==(broken?1:0)||!output.includes(expected))throw new Error('Recipe failed: '+recipe+' '+output);
    console.log('recipe '+recipe+' '+expected+' exit '+result.status);
  }
}
for(const broken of [false,true]){
  const result=spawnSync(process.execPath,['examples/provider-status/demo.mjs',...(broken?['--broken']:[])],{cwd:root,encoding:'utf8',timeout:10000});
  if(result.error)throw result.error;
  const output=(result.stdout??'')+(result.stderr??'');
  const expected=broken?'CONTRACT_VIOLATION':'PASS';
  if(result.status!==(broken?1:0)||!output.includes(expected)||!output.includes('servers=0, sockets=0, exchanges=0, timers=0'))throw new Error('Provider status verification failed: '+output);
  console.log('provider-status '+expected+' exit '+result.status);
}
