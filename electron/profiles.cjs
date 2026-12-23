const fs = require('fs'), path = require('path');
const repo = 'kokkas56/NotYourSpace-delivery';
const dirs = ['mods','config','defaultconfigs','resourcepacks','shaderpacks','kubejs','emotes','patchouli_books'];
function canonical(p) {
  const full = path.resolve(p);
  if (fs.existsSync(full)) return fs.realpathSync.native(full);
  if (path.dirname(full) === full) throw Error('Диск недоступен');
  return path.join(canonical(path.dirname(full)), path.basename(full));
}
function separate(a,b) {
  if (!a || !b) return;
  const [x,y] = [a,b].map(p=>path.normalize(canonical(p)+path.sep).toLowerCase());
  if (x.startsWith(y) || y.startsWith(x)) throw Error('Выбери отдельную папку вне другой сборки');
}
function init(data,defaults) {
  const file = sky => path.join(data,sky?'settings-forge.json':'settings.json');
  const flag = path.join(data,'active-forge');
  const marker=path.join(data,'active-profile');
  const current=fs.existsSync(marker)?fs.readFileSync(marker,'utf8').trim():fs.existsSync(flag)?'forge':'neo';
  const user=id=>/^local-[0-9a-f-]{36}$/.test(id);
  const local=user(current);
  const target=id=>{
    if(user(id))return path.join(data,id+'.json');
    if(!['forge','neo'].includes(id))throw Error('Неизвестный профиль');
    return file(id==='forge');
  };
  function read(id) {
    if (!fs.existsSync(target(id))) return id==='neo'?defaults:null;
    const saved = JSON.parse(fs.readFileSync(target(id),'utf8'));
    const root = require('./portable.cjs');
    if (root && saved.portableRoot && root !== saved.portableRoot) {
      for (const key of ['gameDir','authorSourceDir','lastPackDir','javaPath']) {
        if (!saved[key]) continue;
        const rel = path.relative(saved.portableRoot, saved[key]);
        if (!path.isAbsolute(rel) && !rel.startsWith('..')) saved[key] = path.join(root, rel);
      }
      saved.portableRoot = root;
    }
    return saved;
  }
  const sky=current==='forge'||(local&&read(current)?.minecraftVersion==='1.20.1');
  function ids(){return ['neo','forge',...fs.readdirSync(data).filter(x=>x.endsWith('.json')&&user(x.slice(0,-5))).map(x=>x.slice(0,-5))]}
  function list(){return ids().map(id=>{
    const v=read(id);
    return {id,active:id===current,name:id==='neo'?'MineVillagers':id==='forge'?'NotYourSpace':v.localName,dir:v?.gameDir,forge:id==='forge'||v?.minecraftVersion==='1.20.1'};
  })}
  function validate(s,other,skip=current) {
    for(const v of other?[other]:ids().filter(id=>id!==skip).map(read)){
      if(!v)continue;
      for(const a of [s.gameDir,s.authorSourceDir]) for(const b of [v.gameDir,v.authorSourceDir]) separate(a,b);
    }
  }
  function select(s,dir,id=current==='forge'?'neo':'forge',custom) {
    if(custom){
      const label=String(custom.name||'').trim().slice(0,48);
      if(!dir||!label)throw Error('Укажи название и папку');
      id='local-'+require('crypto').randomUUID();
      const v={...defaults,local:true,localName:label,gameDir:dir,authorMode:false,authorSourceDir:dir,packRepo:'',autoUpdatePack:false,
        accounts:s.accounts,selectedAccount:s.selectedAccount,memoryMaxMb:s.memoryMaxMb,language:s.language,musicOn:s.musicOn,musicVol:s.musicVol,
        ...(custom.forge?{minecraftVersion:'1.20.1',neoforgeVersion:'47.4.10'}:{})};
      validate(v,null,id);
      fs.writeFileSync(target(id),JSON.stringify(v,null,2),{flag:'wx'});
    }
    let next=read(id);
    if(!next&&id!=='forge')throw Error('Профиль не найден');
    if(!next) {
      if(!dir) return false;
      const home = s.authorMode && fs.existsSync(path.join(dir,'mods')) && fs.readdirSync(path.join(dir,'mods')).some(x=>/^notyourspace-1\.20\.1.*\.jar$/i.test(x));
      if(!home && fs.readdirSync(dir).length) throw Error('Для новой сборки нужна пустая папка');
      next={...defaults, gameDir:dir,authorMode:s.authorMode,authorSourceDir:dir,accounts:s.accounts,selectedAccount:s.selectedAccount,
        memoryMaxMb:s.memoryMaxMb,musicOn:s.musicOn,musicVol:s.musicVol,language:s.language,packRepo:repo,
        minecraftVersion:'1.20.1',neoforgeVersion:'47.4.10',width:1920,height:1080,packMode:'dirs',syncDirs:dirs,
        strictDirs:['mods'],publishServers:[],seedFiles:['config/**'],useEarly:true};
      validate(next,null,id);
      fs.writeFileSync(file(true),JSON.stringify(next,null,2),{flag:'wx'});
    }
    validate(next,null,id);
    fs.writeFileSync(marker+'.tmp',id);fs.renameSync(marker+'.tmp',marker);
    return true;
  }
  return {sky,local,current,list,file:target(current),load:()=>read(current),needsFolder:(id='forge')=>!read(id),validate,select};
}
module.exports={repo,dirs,init,separate};
