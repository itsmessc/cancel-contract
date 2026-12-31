import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const guide=readFileSync(new URL('../docs/GETTING-STARTED.md',import.meta.url),'utf8').replaceAll('\r\n','\n');
for(const file of ['examples/getting-started/app.mjs','examples/getting-started/app.test.mjs']){
  const marker='<!-- example:'+file+' -->\n~~~js\n';
  const parts=guide.split(marker);
  assert.equal(parts.length,2,'Missing or duplicate example marker: '+file);
  const end=parts[1].indexOf('\n~~~');
  assert.ok(end>=0,'Unclosed example: '+file);
  const actual=parts[1].slice(0,end);
  const expected=readFileSync(new URL('../'+file,import.meta.url),'utf8').replaceAll('\r\n','\n').trimEnd();
  assert.equal(actual,expected,'Documentation example drift: '+file);
}
console.log('Getting-started code blocks match the executable examples.');
