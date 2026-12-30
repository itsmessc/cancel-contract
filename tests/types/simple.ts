import { assertCancellation, createCancellationTester } from 'cancel-contract';
import type { CancellationOptions, CancellationVerification } from 'cancel-contract';
const options: CancellationOptions = {app: _url => (_req,res)=>{res.end();},path:'/search'};
const result:Promise<CancellationVerification>=assertCancellation(options);
void result;
// @ts-expect-error factory must return a handler
void assertCancellation({app:()=> 'http://localhost'});
// @ts-expect-error unsupported action belongs in advanced API
void assertCancellation({app:options.app,action:'server-deadline'});
const check=createCancellationTester({app:options.app});
const routeResult:Promise<CancellationVerification>=check('/search');
void routeResult;
// @ts-expect-error route is passed to the returned tester
createCancellationTester({app:options.app,path:'/search'});
