import { createMultiCancellationTester } from 'cancel-contract';
const check=createMultiCancellationTester({
  dependencies:['search','recommendations'],
  app: urls => {
    const search:string=urls.search;
    const recommendations:string=urls.recommendations;
    void search;void recommendations;
    // @ts-expect-error unknown dependency
    void urls.other;
    return (_req,res)=>{res.end();};
  }
});
void check('/search');

void check({path:'/search',dependencies:['search']});
// @ts-expect-error unknown route dependency
void check({path:'/search',dependencies:['third']});
// @ts-expect-error explicit subset requires dependency list
void check({path:'/search'});
const upload=createMultiCancellationTester({
  dependencies:['one','two'],method:'POST',phase:'upload',upload:{first:'some',rest:new Uint8Array([1])},
  action:'client-deadline',clientDeadlineMs:25,app:_urls=>(_req,res)=>{res.end();}
});
void upload({path:'/upload',dependencies:['two','one']});
