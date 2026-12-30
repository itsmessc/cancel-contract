import { StringDecoder } from 'node:string_decoder';

/** Observe an actual data-bearing, blank-line terminated SSE event without keeping its payload. */
export class FirstSseEvent {
  #decoder=new StringDecoder('utf8');
  #remaining=65536;
  #line='';
  #hasData=false;
  #afterCR=false;
  #first=true;
  #seen=false;
  get seen():boolean{return this.#seen;}
  get exhausted():boolean{return this.#remaining===0&&!this.#seen;}
  push(chunk:Buffer|string):boolean{
    if(this.#seen||this.exhausted)return this.#seen;
    const bytes=typeof chunk==='string'?Buffer.from(chunk):chunk;
    const input=bytes.subarray(0,this.#remaining);
    this.#remaining-=input.length;
    const decoded=this.#decoder.write(input);
    for(const char of decoded){
      if(this.#first){this.#first=false;if(char==='\uFEFF')continue;}
      if(char==='\n'&&this.#afterCR){this.#afterCR=false;continue;}
      this.#afterCR=char==='\r';
      if(char==='\r'||char==='\n'){
        if(this.#line===''){
          if(this.#hasData){this.#seen=true;this.#line='';return true;}
          this.#hasData=false;
        }else if(this.#line==='data'||this.#line.startsWith('data:'))this.#hasData=true;
        this.#line='';
      }else this.#line+=char;
    }
    return false;
  }
}
