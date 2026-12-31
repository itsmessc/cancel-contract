import test from 'node:test';
import assert from 'node:assert/strict';
import { FirstSseEvent } from '../../dist/http/sse.js';

// Independent, line-oriented SSE oracle. A data field must be followed by a
// blank line; comments, other fields and an unfinished event do not dispatch.
function firstEvent(text) {
  const lines=text.replace(/^\uFEFF/,'').split(/\r\n|\r|\n/);
  lines.pop();
  let data=false;
  for(const line of lines){
    if(line===''){if(data)return true;data=false;continue;}
    if(line[0]!==':'&&line.split(':',1)[0]==='data')data=true;
  }
  return false;
}

test('seeded SSE fragmentation matches an independent event parser',()=>{
  let seed=0x51eea11;
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};
  const lines=['',': heartbeat','data: hello','data','data: café 🧪','data:','id: 42',
    'event: update','data : not-a-field','Data: wrong-case','retry: 250','unknown: x'];
  const ends=['\n','\r','\r\n'];
  for(let i=0;i<1200;i++){
    let text=i%3===0?'\uFEFF':'';
    const count=1+random()%24;
    for(let j=0;j<count;j++)text+=lines[random()%lines.length]+ends[random()%ends.length];
    if(i%4===0)text+='data: unfinished';
    const bytes=Buffer.from(text);
    const parser=new FirstSseEvent();
    let offset=0;
    while(offset<bytes.length){
      const size=1+random()%9;
      parser.push(bytes.subarray(offset,offset+size));offset+=size;
    }
    assert.equal(parser.seen,firstEvent(text),'seeded case '+i+' '+JSON.stringify(text));
  }
});
