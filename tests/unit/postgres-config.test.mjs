import test from 'node:test';
import assert from 'node:assert/strict';
import { assertPostgresCancellation } from 'cancel-contract';

test('Postgres options fail closed before creating connections',async()=>{
  let called=0;
  const database=()=>{called++;throw new Error('unused');};
  const app=()=>{throw new Error('unused');};
  const base={database,app};
  for(const options of [
    {...base,path:'https://example.invalid/'},
    {...base,withinMs:0},
    {...base,withinMs:100,pollMs:100},
    {...base,action:'server-deadline'},
    {...base,clientDeadlineMs:10},
    {...base,unexpected:true},
    {...base,method:'POST',upload:{first:'a',rest:'b'}},
    {...base,method:'GET',body:'not valid'},
    {...base,method:'POST',headers:{connection:'close'}},
    {...base,expectedStatus:500},
    {...base,transaction:'true'},
    {...base,get path(){throw new Error('getter executed');}},
  ]) await assert.rejects(assertPostgresCancellation(options),TypeError);
  assert.equal(called,0);
});
