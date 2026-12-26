// An isolated preview with its own saves. Never sync it into the player's
// folder, the author's source, or the developer's ongoing working copy.
const fs=require('fs'),path=require('path');
const files=require('./team-files.cjs');
const {separate}=require('./profiles.cjs');

async function install({w,remote,early,progress,check,sources,stage=require('./sky.cjs').stage,ok=require('./net.cjs').fileOk}){
  if(w.exists())return;
  for(const src of sources)separate(src,w.dir);
  if(fs.existsSync(w.work))throw Error('Папка теста уже существует без списка файлов. Сохрани её отдельно перед повторной установкой.');
  const row=await remote.trial();
  fs.mkdirSync(w.dir,{recursive:true});
  const tmp=fs.mkdtempSync(path.join(w.dir,'download-'));
  let patch;
  try{
    const blob=await remote.download(row,tmp);
    patch=files.decode(blob,row.uid);
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
  const manifest=await early.manifest('early-4');
  if(manifest.version!==4||manifest.tag!=='early-4')throw Error('Требуется исходная версия №4');
  const replaced=new Set(patch.files.map(f=>f.path));
  const pending=path.join(w.dir,'pending');
  const root=path.join(pending,'.villagers','stage',manifest.tag);
  const unchanged=manifest.files.filter(f=>!replaced.has(f.path));
  // Reuse only exact matches from local copies, never user data or links.
  let i=0;
  for(const f of unchanged){
    if(++i%50===0)progress({stage:'pack',text:'Сверяю файлы №4',bytes:i,total:unchanged.length});
    if(!files.allowed(f.path))continue;
    const dest=path.join(root,f.path);
    if(fs.existsSync(dest))continue;
    for(const src of sources){
      if(!src)continue;
      const from=path.join(src,f.path);
      if(!await ok(from,f.sha1,f.size))continue;
      await fs.promises.mkdir(path.dirname(dest),{recursive:true});
      await fs.promises.copyFile(from,dest,fs.constants.COPYFILE_EXCL);
      break;
    }
  }
  const staged=await stage({...manifest,files:unchanged},pending,progress,true);
  check();
  if(root!==staged)throw Error('Проверь папку загрузки');
  for(const f of patch.files){
    const dest=files.target(root,f.path);
    if(f.sha){
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      fs.writeFileSync(dest,f.bytes);
    }else if(fs.existsSync(dest))throw Error('Лишний файл в тестовой сборке '+f.path);
  }
  const expected=new Set([...unchanged,...patch.files.filter(f=>f.sha)].map(f=>f.path));
  for(const item of fs.readdirSync(root,{recursive:true,withFileTypes:true})){
    if(item.isDirectory())continue;
    const rel=path.relative(root,path.join(item.parentPath||item.path,item.name)).split(path.sep).join('/');
    if(!item.isFile()||!expected.delete(rel))throw Error('Посторонний файл в папке установки '+rel);
  }
  if(expected.size)throw Error('Тест №5 загрузился не полностью');
  await w.adopt(root,5);
}
module.exports={install};
