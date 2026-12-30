import cancel = require('cancel-contract');
import schema = require('cancel-contract/result.schema.json');

const check: cancel.CancellationTester = cancel.createCancellationTester({
  app: _url => (_req, res) => { res.end(); }
});
const result: Promise<cancel.CancellationVerification> = check('/search');
const single: Promise<cancel.CancellationVerification> = cancel.assertCancellation({
  app: _url => (_req, res) => { res.end(); },
  path: '/search'
});
const reportSchemaTitle: string = schema.title;
void result;void single;void reportSchemaTitle;
// @ts-expect-error unsupported action cannot be silently accepted
cancel.assertCancellation({app:_url=>(_req,res)=>{res.end();},action:'server-deadline'});
