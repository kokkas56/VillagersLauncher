const delta=require('./sky-files.cjs');
const fs=require('fs'), path=require('path'), crypto=require('crypto');
const {repo,dirs}=require('./profiles.cjs');
const early=require('./early.cjs'), net=require('./net.cjs');
const shaders=require('./shaders.cjs');
const {managed}=require('./managed-configs.cjs');
const archive='kokkas56/NotYourSpace-pack';
function check(f) {
  const parts=f.path.split('/');
  if(!dirs.includes(parts[0]) || parts.length<2 || parts.some(p=>!p || /[\\:\0]|[. ]$/.test(p))) throw Error('Недопустимый путь сборки');
}
function source(root) {
  const out=[];
  function walk(rel){
    const file=path.join(root,rel);
    if(!fs.existsSync(file)) return;
    if(fs.lstatSync(file).isSymbolicLink()) throw Error('Ссылка в сборке: '+rel);
    for(const de of fs.readdirSync(file,{withFileTypes:true})){
      const r=rel+'/'+de.name;
      if(de.name.startsWith('.') || de.isSymbolicLink()) continue;
      if(rel==='shaderpacks'){
        // Generated on the client from pinned Modrinth sources. Never upload
        // generated Euphoria folders, individual settings or unrelated files.
        if(shaders.packs.includes(de.name) || /EuphoriaPatches|^Complementary/i.test(de.name)) continue;
        if(de.isDirectory()){
          const inner=path.join(file,de.name,'shaders');
          if(!fs.existsSync(inner) || !fs.lstatSync(inner).isDirectory()) continue;
        }else if(!/\.zip$/i.test(de.name)) continue;
      }
      if(de.isDirectory()){walk(r);continue}
      if(!de.isFile() || /(?:\.disabled|\.bak|\.log|\.part|\.key|\.pem|\.old|\.tmp|\.exe|\.cmd|\.ps1|\.bat|\.txt~)$/i.test(r)) continue;
      if(/^mods\//.test(r) && !/^mods\/[^/]+\.jar$/i.test(r)) continue;
      if(/^config\//.test(r) && !managed(r) && !/^config\/(?:fancymenu|ftbquests|openloader|paxi)\//i.test(r)){
        // Личные настройки из рабочей игры никогда не экспортируются.
        continue;
      }
      out.push({path:r,seed:false});
    }
  }
  dirs.forEach(walk);
  const preset=path.join(root,'.villagers','defaults');
  if(!fs.existsSync(preset)) throw new Error('В источнике отсутствует список начальных настроек .villagers/defaults');
  {
    const defaults=JSON.parse(fs.readFileSync(preset,'utf8'));
    for(const name of defaults){
      const f={path:name,seed:true};check(f);
      if(!name.startsWith('config/') || out.some(o=>o.path===name)) continue;
      if(managed(name))throw Error('В папке автора отсутствует обязательная настройка '+name);
      const abs=path.join(root,'.villagers','preset',name);
      if(!fs.existsSync(abs)) throw new Error('Отсутствует начальная настройка '+name);
      out.push({...f,abs});
    }
  }
  return out;
}
const digest=b=>crypto.createHash('sha1').update(b).digest('hex');
function groups(files) {
  const result=[];
  let part, size=0;
  for(const f of files){
    check(f);
    if(!part || size+f.size>32*1024*1024) {part=[];result.push(part);size=0}
    f.part=result.length;f.offset=size;size+=f.size;part.push(f);
  }
  return result;
}
async function publish({title,text},s,token,progress,api,upload,scan) {
  if(!s.authorMode || !token || !early.masterNow()) throw Error('Для публикации нужен токен автора и действующий мастер-ключ VKF');
  const get=route=>api('GET','/repos/'+route,token);
  for(const name of [archive,repo]) {
    const meta=await get(name);
    if(meta.full_name!==name || meta.private!==(name===archive) || !meta.permissions?.push) throw Error('Проверь видимость и права на '+name);
  }
  const rels=await get(repo+'/releases?per_page=100');
  const catalog=await early.keys(true);
  const latest=Math.max(0,...Object.values(catalog.releases).map(r=>r.version));
  if(rels.some(r=>!r.draft&&/^early-\d+$/.test(r.tag_name)&&Number(r.tag_name.slice(6))>latest))
    throw Error('Не удалось подтвердить предыдущий выпуск. Обнови список и повтори публикацию.');
  const partial=rels.find(r=>r.draft && r.name===title && r.body===text && /^early-\d+$/.test(r.tag_name));
  const version=partial?Number(partial.tag_name.slice(6)):Math.max(0,...rels.map(r=>Number(r.tag_name.match(/^early-(\d+)$/)?.[1]||0)),latest)+1;
  if(version<=latest)throw Error('Черновик устарел. Создай выпуск с новым названием.');
  const tag='early-'+version, date=new Date().toISOString();
  const cache=path.join(s.authorSourceDir,'.villagers','delivery',tag);
  fs.mkdirSync(cache,{recursive:true});
  const ticket=path.join(cache,'wrapped.json');
  const resume=partial&&fs.existsSync(ticket)?JSON.parse(fs.readFileSync(ticket,'utf8')):null;
  const prep=await early.prepareRelease(tag,version,{title,resume});
  fs.writeFileSync(ticket,JSON.stringify(prep.entry));
  const files=await scan(s.authorSourceDir,progress,true);
  if(!files.some(f=>/^mods\/notyourspace-1\.20\.1.*\.jar$/i.test(f.path)) || files.some(f=>/^mods\/.*1\.21\.1.*\.jar$/i.test(f.path))) throw Error('Выбери папку Forge с NotYourSpace 1.20.1');
  for(const f of files) if(s.authorOptional?.includes(f.path)) f.optional=true;
  const priorTag='early-'+latest;
  const prev=latest?await early.manifest(priorTag):null;
  if(prev&&(prev.tag!==priorTag||prev.version!==latest||![1,2].includes(prev.schema)))throw Error('Проверь предыдущий выпуск');
  const oldKey=prev?.schema===2?await early.keyFor(priorTag):null;
  const layout=path.join(cache,'layout.json');
  const prior=resume&&fs.existsSync(layout)?JSON.parse(fs.readFileSync(layout,'utf8')):[];
  const parts=delta.plan(files,prev,oldKey,tag,prep.key,groups,prior);
  fs.writeFileSync(layout,JSON.stringify(files));
  prep.entry.sources=[...new Set(files.map(f=>f.from).filter(from=>from!==tag))];
  fs.writeFileSync(ticket,JSON.stringify(prep.entry));
  const manifest={schema:2,name:'NotYourSpace',version,tag,date,minecraft:'1.20.1',loader:{type:'forge',version:'47.4.10'},java:17,strictDirs:['mods'],syncDirs:dirs,files,early:{},changelog:[{version,title,text,date,added:[],removed:[],changed:[]}]};
  const create=name=>api('POST','/repos/'+name+'/releases',token,{tag_name:tag,name:title||tag,body:text||'',draft:true,prerelease:true});
  const drafts=await get(archive+'/releases?per_page=100');
  const original=drafts.find(r=>r.draft && r.tag_name===tag && r.name===title)||await create(archive), channel=partial||await create(repo);
  const put=async(name,rel,file,b)=>{
    const a=await upload(name,rel,file,b,token);
    if(a.size!==b.length || (a.digest && a.digest!=='sha256:'+crypto.createHash('sha256').update(b).digest('hex'))) throw Error('Ошибка проверки '+file);
  };
  const pair=async(file,b,part)=>{
    const temp=path.join(cache,file+'.enc');
    const prior=resume&&fs.existsSync(temp)?fs.readFileSync(temp):null;
    const blob=delta.encode(part,b,prep.key,prior);
    if(blob!==prior)fs.writeFileSync(temp,blob);
    await Promise.all([put(archive,original,file,b),put(repo,channel,file+'.enc',blob)]);
  };
  const queue=parts.entries();
  async function worker(){for(const [i,part] of queue){
    progress({stage:'publish',text:'NotYourSpace · '+(i+1)+' / '+parts.length,bytes:i,total:parts.length});
    const buf=Buffer.concat(part.map(f=>{
      const b=fs.readFileSync(f.seed?path.join(s.authorSourceDir,'.villagers','preset',f.path):path.join(s.authorSourceDir,f.path));
      if(digest(b)!==f.sha1) throw Error('Файл изменился при публикации: '+f.path);
      return b;
    }));
    await pair('part-'+(i+1),buf,part);
  }}
  await Promise.all([worker(),worker()]);
  progress({stage:'publish',text:'Публикую список файлов',indeterminate:true});
  const plain=Buffer.from(JSON.stringify(manifest));
  await put(archive,original,'manifest.json',plain);
  await put(repo,channel,'manifest.enc',early.encrypt(prep.key,plain));
  for(const [name,r] of [[archive,original],[repo,channel]]) await api('PATCH','/repos/'+name+'/releases/'+r.id,token,{draft:false,prerelease:true,make_latest:'false'});
  await prep.commit();
  for(let n=1;n<=parts.length;n++)fs.rmSync(path.join(cache,'part-'+n+'.enc'),{force:true});
  fs.rmSync(layout,{force:true});
  return {version,tag,early:true,message:'NotYourSpace #'+version+' · по коду'};
}
async function stage(manifest,dir,progress,verify) {
  if((manifest.schema!=null&&![1,2].includes(manifest.schema))||manifest.loader?.type!=='forge'||manifest.minecraft!=='1.20.1'||manifest.loader.version!=='47.4.10'||!/^early-\d+$/.test(manifest.tag)) throw Error('Чужая версия сборки');
  const key=await early.keyFor(manifest.tag);
  if(!key) throw Error('Нужен код выпуска');
  const dest=path.join(dir,'.villagers','stage',manifest.tag);
  const parts=new Map();
  for(const f of manifest.files){
    check(f);
    if(!Number.isSafeInteger(f.part)||f.part<1) throw Error('Ошибка части');
    if(manifest.schema===2)delta.validate(f,manifest.version);
    const abs=path.join(dir,f.path);
    if(fs.existsSync(abs)&&(f.seed || await net.fileOk(abs,f.sha1,f.size))) continue;
    const staged=path.join(dest,f.path);
    if(await net.fileOk(staged,f.sha1,f.size)) continue;
    const source=manifest.schema===2?f.from:manifest.tag;
    const id=source+'/'+f.part;
    if(!parts.has(id))parts.set(id,{source,n:f.part,list:[]});
    parts.get(id).list.push(f);
  }
  let i=0;
  for(const {source,n,list} of parts.values()){
    progress({stage:'pack',text:'NotYourSpace · '+(++i)+' / '+parts.size,bytes:i-1,total:parts.size});
    const url='https://github.com/'+repo+'/releases/download/'+source+'/part-'+n+'.enc';
    const fetchBytes=async(start,end)=>{
      for(let attempt=0;;attempt++){
        try {
          const opts={signal:AbortSignal.timeout(1200000)};
          if(start!==undefined)opts.headers={Range:'bytes='+start+'-'+(end-1)};
          const r=await net.fetchRaw(url,opts);
          if(!r.ok)throw Error('HTTP '+r.status);
          const partial=r.status===206;
          if(partial&&!r.headers.get('content-range')?.startsWith('bytes '+start+'-'+(end-1)+'/'))
            throw Error('Неверный диапазон');
          return {blob:Buffer.from(await r.arrayBuffer()),partial};
        }catch(error){
          if(attempt===3)throw Error('Не удалось скачать '+source+' / '+n+'. Нажми «Установить и играть» для продолжения. '+error.message);
          progress({stage:'pack',text:'Повтор загрузки части '+n+' · '+(attempt+1)+'/3'});
          await new Promise(resolve=>setTimeout(resolve,1000*2**attempt));
        }
      }
    };
    const save=(f,b)=>{
      if(b.length!==f.size||digest(b)!==f.sha1)throw Error('Не прошла проверка '+f.path);
      const file=path.join(dest,f.path);
      fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,b);
    };
    if(manifest.schema===2)await delta.receive(list,key,fetchBytes,save);
    else{
      const raw=early.decrypt(key,(await fetchBytes()).blob);
      for(const f of list)save(f,raw.subarray(f.offset,f.offset+f.size));
    }
  }
  return dest;
}
module.exports={source,publish,stage,groups};
