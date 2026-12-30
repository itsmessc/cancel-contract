import test from 'node:test';
import assert from 'node:assert/strict';
import { FirstSseEvent } from '../../dist/http/sse.js';

test('SSE parser handles BOM, split field, CRLF and UTF-8 data',()=>{
  const parser=new FirstSseEvent();
  const bytes=Buffer.from('\uFEFF: ignored\r\n\r\n'+'data: naïve\r\n\r\n');
  for(const byte of bytes.subarray(0,bytes.length-2))assert.equal(parser.push(Buffer.of(byte)),false);
  assert.equal(parser.push(bytes.subarray(bytes.length-2)),true);
  assert.equal(parser.seen,true);
});
test('comments, ids, event type and unterminated data are not event delivery',()=>{
  const parser=new FirstSseEvent();
  for(const str of [': heartbeat\n\n','id: 1\nevent: done\n\n','data: text\n'])assert.equal(parser.push(str),false);
  assert.equal(parser.push('\n'),true);
});
test('bounded SSE observer never accepts event beyond its inspection budget',()=>{
  const parser=new FirstSseEvent();
  assert.equal(parser.push('x'.repeat(65536)),false);assert.equal(parser.exhausted,true);
  assert.equal(parser.push('\n\ndata: ignored\n\n'),false);assert.equal(parser.seen,false);
});
test('CR-only delimiters and empty data field are valid SSE framing',()=>{
  const parser=new FirstSseEvent();
  assert.equal(parser.push('data\r\r'),true);
});
