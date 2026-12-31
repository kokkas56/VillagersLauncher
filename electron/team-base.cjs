// Only materialise files listed by the authorised release. Never link the
// playable folder to the regular installation or import local extras.
const fs=require('node:fs'),path=require('node:path');
const files=require('./team-files.cjs');
const {separate}=require('./profiles.cjs');

async function reuse(manifest,dir,sources,progress){
  const net=require('./net.cjs');
  const stage=path.join(dir,'.villagers','stage',manifest.tag);
  let copied=0,i=0;
  for(const f of manifest.files){
    if(i++%25===0)progress({stage:'pack',text:'Сверяю с основной сборкой · скопировано '+copied,bytes:i,total:manifest.files.length});
    if(!files.allowed(f.path)||!Number.isSafeInteger(f.size)||f.size<0||!/^[a-f0-9]{40}$/.test(f.sha1))continue;
    const dest=files.target(stage,f.path);
    if(fs.existsSync(dest)||fs.existsSync(path.join(dir,f.path))&&
      (f.seed||await net.fileOk(path.join(dir,f.path),f.sha1,f.size)))continue;
    for(const src of sources){
      let from;
      try{
        from=files.target(src,f.path);
        const st=await fs.promises.lstat(from);
        if(!st.isFile()||st.size!==f.size)continue;
      }catch{continue;}
      await fs.promises.mkdir(path.dirname(dest),{recursive:true});
      // stage() checks the copy itself before deciding which ranges to fetch.
      try{await fs.promises.copyFile(from,dest,fs.constants.COPYFILE_EXCL);}
      catch(e){
        if(['ENOENT','EACCES','EPERM','EBUSY'].includes(e.code))continue;
        throw e;
      }
      if(await net.fileOk(dest,f.sha1,f.size)){copied++;break;}
      await fs.promises.unlink(dest);
    }
  }
  progress({stage:'pack',text:'Скопировано с диска · '+copied+' файлов. Проверяю обновления',bytes:i,total:i});
}
async function prepare({w,root,version,early,pack,progress,check,first}){
  if(!version)throw Error('Попроси автора отправить актуальный выпуск команде');
  if(root)separate(root,w.dir);
  if(pack.readState(w.mirror).version===version)return w.mirror;
  const tag='early-'+version,manifest=await early.manifest(tag);
  if(manifest.version!==version||manifest.tag!==tag||!/^early-[1-9]\d*$/.test(tag))throw Error('Проверь версию выпуска');
  const fresh=first&&!fs.existsSync(w.work)&&!fs.existsSync(w.mirror);
  const list=manifest.files.filter(f=>files.allowed(f.path));
  const delta=!first&&w.exists()&&w.baseline(list);
  const dir=fresh||delta?path.join(w.dir,'initial'):w.mirror;
  const sources=[root,w.work].filter(p=>p&&fs.existsSync(p));
  try{
    check();
    if(fresh||delta){
      // A new installation only needs one copy on disk. Keep interrupted
      // downloads resumable, but never adopt unlisted files from staging.
      if(!list.some(f=>/^mods\/notyourspace-1\.20\.1.*\.jar$/i.test(f.path)))throw Error('Неполная сборка');
      const base={...manifest,files:delta?delta.needed:list};
      await reuse(base,dir,sources,progress);
      const stage=await require('./sky.cjs').stage(base,dir,progress,true);
      check();
      if(delta)return {stage,list};
      const clean=fs.mkdtempSync(path.join(w.dir,'install-'));
      for(const f of list){
        const src=files.target(stage,f.path),dst=files.target(clean,f.path);
        fs.mkdirSync(path.dirname(dst),{recursive:true});
        fs.renameSync(src,dst);
      }
      await w.adopt(clean,version,list);
      return null;
    }
    await reuse(manifest,dir,sources,progress);
    check();
    await pack.sync(manifest,w.mirror,progress);
    return w.mirror;
  }finally{progress(null);}
}
module.exports={prepare};
