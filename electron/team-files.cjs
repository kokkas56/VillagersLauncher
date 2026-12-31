const fs=require('fs'), path=require('path'), crypto=require('crypto');
const {hash}=require('./team-github.cjs');
const {dirs,separate}=require('./profiles.cjs');
const {packs}=require('./shaders.cjs');
const {managed}=require('./managed-configs.cjs');
const MAX=256*1024*1024;
const ensure=(ok,msg)=>{if(!ok)throw Error(msg);};
const read=(f,fallback)=>fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):fallback;
function save(file,obj){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file+'.tmp',JSON.stringify(obj,null,2));
  fs.renameSync(file+'.tmp',file);
}
function allowed(rel){
  if(typeof rel!=='string'||rel.length>300)return false;
  const [dir,name,...rest]=rel.split('/');
  if(!dirs.includes(dir)||!name||rel.split('/').some(s=>!s||s.startsWith('.')||/[. ]$|[\\:"<>|?*\x00-\x1f]|^(?:con|nul|prn|aux|com\d|lpt\d)(?:\.|$)/i.test(s)))return false;
  // The actual Tetra add-on contains "secrets" in its published name.
  if(rel==='mods/FenixRPG - tetra secrets_of_forging_revelations-1.3.4-1.20.1-b.jar')return true;
  if(/(?:token|secret|password|credential|private[-_]?key)|\.(?:exe|bat|cmd|ps1|dll|so|dylib|lnk|vbs|pem|key|log|bak|disabled|tmp|part|old|class|url|com|msi|sh)$/i.test(rel))return false;
  if(dir==='mods')return rest.length===0&&/\.jar$/i.test(name);
  if(dir==='config'&&!managed(rel)&&!['fancymenu','ftbquests','openloader','paxi'].includes(name.toLowerCase()))return false;
  if(dir==='shaderpacks'&&(packs.includes(name)||/EuphoriaPatches|^Complementary/i.test(name)||(!rest.length&&!/\.zip$/i.test(name))))return false;
  return !/\.jar$/i.test(rel);
}
function target(root,rel){
  ensure(allowed(rel),'Файл вне состава NotYourSpace: '+String(rel).slice(0,200));
  let p=root;
  for(const name of rel.split('/')){
    p=path.join(p,name);
    const st=fs.lstatSync(p,{throwIfNoEntry:false});
    if(st)ensure(!st.isSymbolicLink()&&(st.isDirectory()||st.isFile()&&st.nlink===1),'Ссылки запрещены: '+rel);
  }
  return p;
}
async function scan(root,copy){
  const files={};
  async function visit(rel){
    const from=path.join(root,rel);
    const st=await fs.promises.lstat(from).catch(e=>{if(e.code!=='ENOENT')throw e;});
    if(!st||st.isSymbolicLink())return;
    if(st.isDirectory()){
      if(rel.startsWith('shaderpacks/')&&rel.split('/').length===2&&!fs.existsSync(path.join(from,'shaders')))return;
      for(const name of await fs.promises.readdir(from))if(!name.startsWith('.'))await visit(rel+'/'+name);
    }else if(st.isFile()&&allowed(rel)){
      const dest=copy&&path.join(copy,rel);
      if(dest){
        await fs.promises.mkdir(path.dirname(dest),{recursive:true});
        await fs.promises.copyFile(from,dest,fs.constants.COPYFILE_EXCL);
      }
      const h=crypto.createHash('sha256');
      for await(const part of fs.createReadStream(dest||from))h.update(part);
      files[rel]={sha:h.digest('hex'),size:st.size};
    }
  }
  for(const d of dirs)await visit(d);
  return files;
}
function diff(before,after){
  return [...new Set([...Object.keys(before),...Object.keys(after)])].sort()
    .filter(p=>before[p]?.sha!==after[p]?.sha)
    .map(p=>({path:p,old:before[p]?.sha||null,sha:after[p]?.sha||null,size:after[p]?.size||0}));
}
function summary(changes){
  return ['Добавлено '+changes.filter(f=>!f.old).length,'изменено '+changes.filter(f=>f.old&&f.sha).length,
    'удалено '+changes.filter(f=>!f.sha).length].join(' · ');
}
function encode(work,uid,title,note,files,dev){
  ensure(files.length&&files.length<=3000&&files.reduce((n,f)=>n+f.size,0)<=MAX,'Выбери от 1 до 3000 файлов общим размером до 256 МБ');
  const parts=[Buffer.from(JSON.stringify({version:1,uid,title,note,files,dev})+'\n')];
  for(const f of files){
    const p=target(work,f.path);
    if(!f.sha){ensure(!fs.existsSync(p),'Файл изменился. Обнови список');continue;}
    const bytes=fs.readFileSync(p);
    ensure(bytes.length===f.size&&hash(bytes)===f.sha,'Файл изменился. Обнови список');
    parts.push(bytes);
  }
  return Buffer.concat(parts);
}
function decode(buffer,uid){
  const i=buffer.indexOf(10);
  ensure(i>0&&i<2*1024*1024&&buffer.length<=MAX+2*1024*1024,'Неверный размер предложения');
  const data=JSON.parse(buffer.toString('utf8',0,i));
  ensure(data.uid===uid&&data.version===1&&typeof data.title==='string'&&typeof data.note==='string'&&
    Array.isArray(data.files)&&data.files.length>0&&data.files.length<=3000,'Неверный формат предложения');
  let at=i+1;
  const seen=new Set(),valid=x=>x===null||typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
  const files=data.files.map(({path:p,sha,old,size})=>{
    ensure(allowed(p)&&valid(sha)&&valid(old)&&sha!==old&&Number.isSafeInteger(size)&&size>=0&&
      (sha||!size)&&!seen.has(p.toLowerCase()),'Недопустимый путь, размер или повтор файла');
    seen.add(p.toLowerCase());
    const bytes=buffer.subarray(at,at+size);at+=size;
    ensure(bytes.length===size&&(!sha||hash(bytes)===sha),'Нарушена целостность '+p);
    return {path:p,sha,old,size,bytes};
  });
  ensure(at===buffer.length,'Лишние данные в предложении');
  return {dev:data.dev,files,title:data.title.slice(0,90),note:data.note.slice(0,300)};
}
function actual(p){return fs.existsSync(p)?hash(fs.readFileSync(p)):null;}
function plan(root,items,choices){
  const map=new Map(), conflicts=[];
  for(const item of items)for(const f of item.files){
    const key=f.path.normalize('NFC').toLowerCase(),group=map.get(key)||[];
    ensure(!group.length||group[0].f.path===f.path,'Конфликт регистра имени файла: '+f.path);
    group.push({f,label:item.by?'@'+item.by+' · '+item.title:item.title});
    map.set(key,group);
  }
  const changes=[];
  let budget=8*1024*1024;
  for(const group of map.values()){
    const f=group[0].f,p=target(root,f.path),current=actual(p);
    if(group.every(x=>current===x.f.sha))continue;
    if(group.every(x=>x.f.old===current&&x.f.sha===f.sha)){changes.push(f);continue;}
    const id=hash(JSON.stringify([f.path,current,group.map(x=>[x.f.sha,x.f.old])]));
    const versions=[{label:'На диске',f:{sha:current,size:current?fs.statSync(p).size:0,src:p}},...group];
    const size=versions.reduce((n,x)=>n+x.f.size,0);
    const editable=size<=budget&&versions.every(x=>x.f.size<=512*1024)&&
      /\.(?:txt|snbt|json5?|mcmeta|toml|js|zs|properties|cfg|ini|ya?ml|xml|lang|glsl|vsh|fsh|csv|md)$/i.test(f.path);
    const variants=versions.map(({label,f:v})=>{
      let text=null;
      if(editable&&v.sha){
        const bytes=v.bytes||fs.readFileSync(v.src);
        ensure(hash(bytes)===v.sha,'Файл изменился, повтори сравнение');
        if(!bytes.includes(0)&&Buffer.from(bytes.toString()).equals(bytes))text=bytes.toString();
      }
      return {label,sha:v.sha,size:v.size,text};
    });
    const canEdit=editable&&variants.every(v=>!v.sha||v.text!==null);
    if(editable)budget-=size;
    const pick=choices?.[id];
    if(!pick){conflicts.push({id,path:f.path,variants,canEdit});continue;}
    let chosen;
    if(typeof pick.text==='string'){
      ensure(canEdit&&Buffer.byteLength(pick.text)<=1024*1024,'Нельзя применить этот текст');
      if(/\.json$/i.test(f.path))try{JSON.parse(pick.text.replace(/^\uFEFF/,''));}catch{throw Error('Проверь JSON в '+f.path);}
      const bytes=Buffer.from(pick.text);
      chosen={bytes,sha:hash(bytes),size:bytes.length};
    }else{
      ensure(Number.isInteger(pick.index)&&versions[pick.index],'Выбери вариант файла');
      chosen=versions[pick.index].f;
    }
    if(chosen.sha!==current)changes.push({...chosen,path:f.path,old:current});
  }
  if(conflicts.length&&!choices)throw Error('Конфликт. Ничего не изменено. Проверь версии: '+conflicts.slice(0,10).map(f=>f.path).join(', '));
  const files=changes.map(({bytes,src,...rest})=>rest);
  const key=hash(JSON.stringify([items.map(i=>i.hash).sort(),files,root]));
  return {key,files,changes,conflicts};
}
function apply(root,backup,changes){
  const done=[];
  fs.mkdirSync(backup,{recursive:true});
  save(path.join(backup,'changes.json'),changes.map(({bytes,...f})=>f));
  try{
    for(const f of changes){
      const p=target(root,f.path),old=path.join(backup,'original',f.path);
      ensure(actual(p)===f.old,'Изменения на диске: '+f.path);
      fs.mkdirSync(path.dirname(p),{recursive:true});
      if(f.old){
        fs.mkdirSync(path.dirname(old),{recursive:true});
        fs.copyFileSync(p,old,fs.constants.COPYFILE_EXCL);
      }
      const tmp=p+'.team-'+crypto.randomUUID();
      try{
        if(f.sha&&f.src){
          fs.copyFileSync(f.src,tmp,fs.constants.COPYFILE_EXCL);
          ensure(actual(tmp)===f.sha,'Изменилась версия '+f.path);
        }else if(f.sha)fs.writeFileSync(tmp,f.bytes,{flag:'wx'});
        ensure(actual(p)===f.old,'Изменения на диске: '+f.path);
        if(f.sha)fs.renameSync(tmp,p);else fs.unlinkSync(p);
      }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
      done.push({p,old:f.old?old:null});
    }
  }catch(e){
    for(const f of done.reverse()){
      if(f.old)fs.copyFileSync(f.old,f.p);
      else fs.unlinkSync(f.p);
    }
    throw e;
  }
}
function workspace(data,uid){
  const dir=path.join(data,'NotYourSpace-team',String(uid));
  const work=path.join(dir,'game'),base=path.join(dir,'base.json'),history=path.join(dir,'history.json');
  const upstream=path.join(dir,'upstream.json');
  const exists=()=>fs.existsSync(base)&&fs.existsSync(path.join(work,'mods'));
  function baseline(list){
    const prev=read(upstream,{});
    if(!prev.origins)return null;
    const kept={},needed=[];
    for(const f of list){
      if(prev.origins[f.path]===f.sha1&&prev.snapshot[f.path]?.size===f.size&&f.sha1)
        kept[f.path]=prev.snapshot[f.path];
      else needed.push(f);
    }
    return {kept,needed};
  }
  const origins=list=>list&&Object.fromEntries(list.map(f=>[f.path,f.sha1]));
  async function adopt(root,version,list){
    if(fs.existsSync(work))throw Error('Рабочая папка уже существует');
    const snapshot=await scan(root);
    save(base,snapshot);
    save(upstream,{version,snapshot,origins:origins(list)});
    fs.renameSync(root,work);
  }
  async function create(source,version=0){
    separate(source,source===path.join(dir,'official')?work:dir);
    ensure(fs.existsSync(path.join(source,'mods'))&&fs.readdirSync(path.join(source,'mods')).some(n=>/^notyourspace-1\.20\.1.*\.jar$/i.test(n)),'Сначала установи и запусти NotYourSpace');
    fs.mkdirSync(dir,{recursive:true});
    const tmp=fs.mkdtempSync(path.join(dir,'new-'));
    const snapshot=await scan(source,tmp);
    if(fs.existsSync(work))fs.renameSync(work,path.join(dir,'previous-'+Date.now()));
    fs.renameSync(tmp,work);
    save(base,snapshot);
    save(upstream,{version,snapshot});
  }
  async function update(source,version,choices={}){
    ensure(exists(),'Сначала создай рабочую копию');
    const prev=read(upstream);
    if(version===prev.version)return {version,count:0};
    ensure(version>prev.version,'Нельзя автоматически понизить версию рабочей копии');
    const list=typeof source==='string'?null:source.list;
    let snapshot;
    if(list){
      const {kept,needed}=baseline(list);
      source=source.stage;
      snapshot=kept;
      for(const f of needed){
        const digest=crypto.createHash('sha256'),verify=crypto.createHash('sha1');
        let size=0;
        for await(const part of fs.createReadStream(target(source,f.path))){
          size+=part.length;digest.update(part);verify.update(part);
        }
        ensure(size===f.size&&verify.digest('hex')===f.sha1,'Файл изменился '+f.path);
        snapshot[f.path]={sha:digest.digest('hex'),size:f.size};
      }
    }else snapshot=await scan(source);
    ensure(Object.keys(snapshot).some(p=>/^mods\/notyourspace-1\.20\.1.*\.jar$/i.test(p)),'Неполная сборка');
    const incoming=diff(prev.snapshot,snapshot).map(f=>({...f,src:target(source,f.path)}));
    const result=plan(work,[{title:'Выпуск #'+version,files:incoming}],choices);
    if(result.conflicts.length)return {conflicts:result.conflicts,version};
    if(result.changes.length)apply(work,path.join(dir,'backups',String(Date.now())),result.changes);
    // Compare future proposals against the published version, even if the
    // developer kept a local variant or combined both versions by hand.
    mark(incoming);
    save(upstream,{version,snapshot,origins:origins(list)});
    // The verified patch is disposable only after the conflict-free commit.
    if(list)for(const f of incoming)if(f.sha){
      try{await fs.promises.unlink(target(source,f.path));}catch{}
    }
    return {version,count:result.changes.length};
  }
  async function changes(){
    ensure(exists(),'Сначала создай рабочую копию');
    return diff(read(base),await scan(work));
  }
  function mark(files){
    const b=read(base);
    for(const f of files)if(f.sha)b[f.path]={sha:f.sha,size:f.size};else delete b[f.path];
    save(base,b);
  }
  function record(hashes,status){
    const h=read(history,{});
    for(const id of hashes)h[id]=status;
    save(history,h);
  }
  return {dir,work,base,exists,create,adopt,baseline,changes,mark,record,history:()=>read(history,{}),update,
    version:()=>read(upstream,{}).version||0,mirror:path.join(dir,'official')};
}
module.exports={hash,allowed,target,read,save,workspace,diff,summary,encode,decode,plan,apply,MAX};
