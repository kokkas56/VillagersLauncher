// An encrypted manifest is a complete snapshot. Each file references one
// immutable asset directly, even when the previous release was also a delta.
const crypto=require('crypto');
const early=require('./early.cjs');
const overhead=28; // early.encrypt: 12 byte nonce and 16 byte authentication tag
const valid=n=>Number.isSafeInteger(n)&&n>=0;
function validate(f,version){
  if(!/^early-[1-9]\d*$/.test(f.from)||Number(f.from.slice(6))>version||
    !valid(f.part)||!f.part||!valid(f.start)||!valid(f.size)||!valid(f.offset)||
    !valid(f.start+f.size+overhead)||typeof f.wrapped!=='string')
    throw Error('Неверная ссылка на файл '+f.path);
}
function unchanged(a,b){
  return b&&a.size===b.size&&a.sha1===b.sha1;
}
function estimate(files,prev){
  const first=prev?.schema!==2;
  const old=new Map((first?[]:prev.files).map(f=>[f.path,f]));
  const send=files.filter(f=>!unchanged(f,old.get(f.path)));
  return {first,count:send.length,bytes:send.reduce((n,f)=>n+2*f.size+overhead,0)};
}
const wrap=(key,b)=>early.encrypt(key,b).toString('base64');
function unwrap(key,f){
  const b=early.decrypt(key,Buffer.from(f.wrapped,'base64'));
  if(b.length!==32)throw Error('Повреждён ключ файла '+f.path);
  return b;
}
function plan(files,prev,oldKey,tag,key,groups,resume=[]){
  const old=new Map((prev?.schema===2?prev.files:[]).map(f=>[f.path,f]));
  const cached=new Map(resume.map(f=>[f.path,f]));
  const send=[];
  for(const f of files){
    const prior=old.get(f.path);
    if(unchanged(f,prior)){
      validate(prior,prev.version);
      const {from,part,offset,start}=prior;
      // Never give a new subscriber a key to another release.
      Object.assign(f,{from,part,offset,start,wrapped:wrap(key,unwrap(oldKey,prior))});
    }else send.push(f);
  }
  const parts=groups(send);
  for(const part of parts){
    let start=0;
    for(const f of part){
      const prior=cached.get(f.path);
      const wrapped=unchanged(f,prior)&&prior.from===tag?prior.wrapped:wrap(key,crypto.randomBytes(32));
      Object.assign(f,{start,from:tag,wrapped});
      start+=f.size+overhead;
    }
  }
  return parts;
}
function encode(files,plain,key,prior){
  if(prior&&prior.length===plain.length+files.length*overhead){
    try{
      if(files.every(f=>decode(f,prior,0,key).equals(plain.subarray(f.offset,f.offset+f.size))))return prior;
    }catch{} // A changed draft may have a different layout.
  }
  return Buffer.concat(files.map(f=>early.encrypt(unwrap(key,f),plain.subarray(f.offset,f.offset+f.size))));
}
function decode(f,data,base,key){
  const i=f.start-base,end=i+f.size+overhead;
  if(i<0||end>data.length)throw Error('Неполная загрузка '+f.path);
  return early.decrypt(unwrap(key,f),data.subarray(i,end));
}
// Coalesce adjacent records. Hosts that ignore Range return the complete
// asset once, from which all requested records can be read.
async function receive(list,key,fetchBytes,save){
  const ranges=[];
  for(const f of [...list].sort((a,b)=>a.start-b.start)){
    const last=ranges.at(-1),end=f.start+f.size+overhead;
    if(last&&last.end===f.start){last.end=end;last.files.push(f);}
    else ranges.push({start:f.start,end,files:[f]});
  }
  for(const r of ranges){
    const {blob,partial}=await fetchBytes(r.start,r.end);
    if(partial&&blob.length!==r.end-r.start)throw Error('Неверный размер скачанной части');
    for(const f of partial?r.files:list)save(f,decode(f,blob,partial?r.start:0,key));
    if(!partial)return;
  }
}
module.exports={plan,estimate,encode,receive,validate};
