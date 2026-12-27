const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),os=require('os'),path=require('path'),crypto=require('crypto');
const files=require('../electron/team-files.cjs'),trial=require('../electron/team-trial.cjs');
const configs=require('../electron/managed-configs.cjs');
const sha=b=>crypto.createHash('sha1').update(b).digest('hex');
const env=t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nys-trial-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const write=(file,b)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,b);};
  return {dir,write};
};
test('ten managed configs are tracked, custom settings survive upgrades',async t=>{
  const {dir,write}=env(t);
  const settings={sky:true,minecraftVersion:'1.20.1',strictDirs:['mods']};
  const mock=(name,exports)=>{const file=require.resolve('../electron/'+name+'.cjs');require.cache[file]={exports};};
  mock('store',{get:()=>settings});
  mock('early',{});
  mock('net',{sha1File:async f=>sha(fs.readFileSync(f))});
  const pack=require('../electron/pack.cjs'),sky=require('../electron/sky.cjs');
  const entries=['sleep_tight-common.toml','everycomp-entries.toml','grapestorcheslogic-common.toml','kokkhud-client.toml','sawmill-common.toml','betterdays-common.toml','c2me.toml','everycomp-hazardous.toml','vanillabackport-client.toml','pickupnotifier/pickupnotifier-client.toml'].map(n=>'config/'+n);
  const local='[general]\ninclude_items = true\nscale = 7\n',incoming='[general]\ninclude_items = false\nscale = 4\n';
  const player=path.join(dir,entries.at(-1)),personal='config/iris.properties';
  for(const name of entries){assert(files.allowed(name));write(path.join(dir,name),local);}
  write(path.join(dir,personal),'personal');
  write(path.join(dir,'.villagers/preset',personal),'defaults');
  write(path.join(dir,'.villagers/defaults'),JSON.stringify([...entries,personal]));
  const source=sky.source(dir);
  assert.deepEqual(source.filter(f=>!f.seed).map(f=>f.path).sort(),[...entries].sort());
  assert.deepEqual(source.filter(f=>f.seed).map(f=>f.path),[personal]);
  assert(!files.allowed(personal));
  const manifest={minecraft:'1.20.1',version:4,files:[{path:entries.at(-1),seed:true,sha1:sha(incoming)}]};
  sky.stage=async m=>{
    const stage=path.join(dir,'.villagers/stage');
    for(const f of m.files)if(!f.seed)write(path.join(stage,f.path),incoming);
    return stage;
  };
  await pack.sync(manifest,dir,()=>{});
  assert.equal(fs.readFileSync(player,'utf8'),local);
  manifest.version++;delete manifest.files[0].seed;
  await pack.sync(manifest,dir,()=>{});
  assert.equal(fs.readFileSync(player,'utf8'),local.replace('true','false'));
  const backups=path.join(dir,'.villagers/backup');
  assert.equal(fs.readFileSync(path.join(backups,fs.readdirSync(backups)[0],entries.at(-1)),'utf8'),local);
  write(player,local);
  await pack.sync(manifest,dir,()=>{});
  assert.equal(fs.readFileSync(player,'utf8'),local);
  assert.equal(configs.merge('config/everycomp-hazardous.toml','[wood]\nblacklist = []','[wood]\nblacklist = ["a"]'),'[wood]\nblacklist = ["a"]');
});
test('preview has no old saves, keeps ordinary developer edits and never reinstalls over trial edits',async t=>{
  const {dir,write}=env(t);
  const w=files.workspace(dir,'1-test-5'),normal=files.workspace(dir,1);
  const old=path.join(normal.work,'saves/world/level.dat');
  write(old,'world');
  write(path.join(normal.work,'mods/old.jar'),'local');
  const added='mods/new.jar',removed='mods/old.jar',existing='mods/punchy.jar';
  write(path.join(dir,'patch',added),'addon');
  const blob=files.encode(path.join(dir,'patch'),1,'test','',[
    {path:added,sha:files.hash('addon'),old:null,size:5},
    {path:removed,old:files.hash('old'),sha:null,size:0}]);
  const opts={w,sources:[normal.work],remote:{trial:async()=>({uid:1}),download:async()=>blob},early:{manifest:async()=>({version:4,tag:'early-4',files:[{path:existing},{path:removed}]})},
    ok:async()=>false,progress(){},check(){},stage:async(m,pending)=>{
      const staged=path.join(pending,'.villagers/stage/early-4');
      for(const f of m.files)write(path.join(staged,f.path),'original');
      return staged;
    }};
  await trial.install(opts);
  assert(!fs.existsSync(path.join(w.work,'saves')));
  assert.equal(fs.readFileSync(old,'utf8'),'world');
  assert.equal(fs.readFileSync(path.join(normal.work,removed),'utf8'),'local');
  assert(!fs.existsSync(path.join(w.work,removed)));
  assert.equal(fs.readFileSync(path.join(w.work,existing),'utf8'),'original');
  assert.equal(w.version(),5);
  assert.deepEqual(await w.changes(),[]);
  write(path.join(w.work,added),'my change');
  await trial.install(opts);
  assert.equal((await w.changes())[0].sha,files.hash('my change'));
});

test('three new game settings preserve personal keys even after another update',()=>{
  for(const [file,key,value] of [['grapestorcheslogic-common','torch_lifetime_min','360'],['sawmill-common','sort_recipes','true'],['kokkhud-client','enableColdSlowdown','false']]){
    const name='config/'+file+'.toml',local='[test]\nscale = 8\n',next='[test]\n'+key+' = '+value+'\nscale = 4\n';
    const result=configs.merge(name,local,next);
    assert.equal(result,next.replace('scale = 4','scale = 8'));
    assert.equal(configs.merge(name,result,next,result),result);
  }
});
test('F1 changes only the intended sleep and wood sections and keeps personal preferences',()=>{
  const sleep='config/sleep_tight-common.toml',wood='config/everycomp-entries.toml';
  const local='[sleep_benefits]\nhealing = "MAX"\nvolume = 7\n[custom]\nhealing = "MAX"';
  const next='[sleep_benefits]\nhealing = "NONE"\nvolume = 2\n[custom]\nhealing = "NONE"\n[bedbugs]\nspawn_chance = 0.0';
  const merged=configs.merge(sleep,local,next);
  assert.equal(merged,local.replace('"MAX"','"NONE"')+'\n[bedbugs]\nspawn_chance = 0.0');
  assert.equal(configs.merge(sleep,merged,next),merged);
  const a='[entries.wood_type.valhelsia_furniture]\nchair = false\n[other]\nchair = false';
  assert.equal(configs.merge(wood,a,a.replaceAll('false','true')),a.replace('false','true'));
  for(const name of ['oculus.properties','defaultoptions/keybindings.txt'])assert(!configs.managed('config/'+name));
});
