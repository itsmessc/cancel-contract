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
