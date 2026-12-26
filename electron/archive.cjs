const {execFile}=require('child_process');
const {binary}=require('./gh-binary.cjs');
const fs=require('fs'),os=require('os'),path=require('path');
const archive='kokkas56/NotYourSpace-pack',channel='kokkas56/NotYourSpace-delivery';
async function cli(args,body){
  for(let n=0;;n++){
    try{return await once(args,body)}catch(error){
      if(n>=6||args[1]==='POST')throw error;
      await new Promise(resolve=>setTimeout(resolve,1500*(n+1)));
    }
  }
}
function once(args,body){
  return new Promise((resolve,reject)=>{
    const proc=execFile(binary(),['api',...args],{cwd:os.homedir(),windowsHide:true,timeout:300000,maxBuffer:4194304},(err,out)=>{
      if(err)return reject(Error('GitHub CLI — проверь вход и права на закрытый архив'));
      try{resolve(JSON.parse(out))}catch{reject(Error('Неверный ответ GitHub'))}
    });
    proc.stdin.on('error',()=>{});
    proc.stdin.end(body);
  });
}
async function connect(repo=archive){
  if(![archive,channel].includes(repo))throw Error('Неизвестный репозиторий');
  if((await cli(['user'])).login!=='kokkas56')throw Error('Для архива нужен GitHub CLI автора');
  const api=(method,url,_,body)=>{
    if(!url.startsWith('/repos/'+repo)||!['GET','POST','PATCH','PUT'].includes(method))throw Error('Чужой архив');
    return cli(['-X',method,url,...(body?['--input','-']:[])],body?JSON.stringify(body):undefined);
  };
  const upload=async(name,r,file,buf)=>{
    if(repo===channel && !file.endsWith('.enc'))throw Error('Только шифрованные файлы');
    if(name!==repo||!/^early-\d+$/.test(r.tag_name)||!r.draft||!/^(?:part-\d+(?:\.enc)?|manifest\.(?:json|enc))$/.test(file))throw Error('Неверный выпуск');
    const hash='sha256:'+require('crypto').createHash('sha256').update(buf).digest('hex');
    const previous=r.assets?.find(a=>a.name===file && a.digest===hash);
    if(previous)return previous;
    const folder=fs.mkdtempSync(path.join(os.tmpdir(),'space-release-')),target=path.join(folder,file);
    try{
      fs.writeFileSync(target,buf);
      for(let i=0;i<6;i++){
        const ok=await new Promise(resolve=>execFile(binary(),['release','upload',r.tag_name,target,'-R',repo,'--clobber'],{cwd:folder,timeout:1800000,windowsHide:true},err=>resolve(!err)));
        const found=(await api('GET','/repos/'+repo+'/releases/'+r.id+'/assets?per_page=100')).find(a=>a.name===file);
        if(found?.digest===hash)return found;
        await new Promise(resolve=>setTimeout(resolve,5000));
      }
      throw Error('Архив не загружен '+file);
    }finally{fs.unlinkSync(target);fs.rmdirSync(folder)}
  };
  return {api,upload};
}
module.exports={connect};
