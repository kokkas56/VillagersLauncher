const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const sha=b=>crypto.createHash('sha1').update(b).digest('hex');
const settings={sky:true,minecraftVersion:'1.20.1',authorMode:true};
const mock=(name,exports)=>{require.cache[require.resolve('../electron/'+name+'.cjs')]={exports};};
const net={sha1File:async f=>sha(fs.readFileSync(f)),fileOk:async(f,h)=>fs.existsSync(f)&&sha(fs.readFileSync(f))===h};
mock('store',{get:()=>settings,getSecret:()=>null});
mock('net',net);
const early=require('../electron/early.cjs'),pack=require('../electron/pack.cjs'),sky=require('../electron/sky.cjs');
const delta=require('../electron/sky-files.cjs');

test('publish, incremental upgrade, deletion only, skipped version, new install and backup',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nys-publish-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const root=settings.authorSourceDir=path.join(dir,'source');
  const write=(d,n,b)=>{const f=path.join(d,n);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,b);};
  const releases={},keys={},assets=new Map(),reads=[];
  let current,ignoreRange=false;
  early.masterNow=()=>true;
  early.keys=async()=>({releases});
  early.keyFor=async tag=>{assert.equal(tag,current);return keys[tag];};
  early.prepareRelease=async(tag,version)=>{
    const entry={version},key=keys[tag]=crypto.randomBytes(32);
    return {entry,key,commit:()=>{releases[tag]=entry;current=tag;}};
  };
  early.manifest=async tag=>JSON.parse(early.decrypt(keys[tag],assets.get(tag+'/manifest.enc')));
  const api=async(method,url,token,body)=>{
    if(method==='POST')return {id:body.tag_name};
    if(method==='PATCH')return {};
    if(url.includes('/releases?'))return [];
    return {full_name:url.slice(7),private:url.endsWith('-pack'),permissions:{push:true}};
  };
  const upload=async(repo,r,name,b)=>{
    assets.set(r.id+'/'+name,b);
    return {size:b.length};
  };
  net.fetchRaw=async(url,{headers})=>{
    const name=url.split('/').slice(-2).join('/'),bytes=assets.get(name);
    assert(bytes);
    if(ignoreRange||!headers){reads.push(bytes.length);return new Response(bytes);}
    const [,a,b]=headers.Range.match(/bytes=(\d+)-(\d+)/);
    reads.push(+b-a+1);
    return new Response(bytes.subarray(+a,+b+1),{status:206,headers:{'Content-Range':'bytes '+a+'-'+b+'/'+bytes.length}});
  };
  const publish=async()=>{
    await sky.publish({title:'fixture',text:'test'},settings,true,()=>{},api,upload,pack.scanSource);
    return early.manifest(current);
  };
  const sync=async(d,m)=>{reads.length=0;await pack.sync(m,d,()=>{});return reads.slice();};
  const core='mods/notyourspace-1.20.1-test.jar',a='mods/a.jar',b='mods/b.jar',c='mods/c.jar';
  write(root,core,'core');write(root,a,'a');write(root,b,'b');write(root,c,'c');
  write(root,'.villagers/defaults','[]');
  const one=await publish();
  const user=path.join(dir,'user'),skip=path.join(dir,'skip');
  settings.authorMode=false;
  await sync(user,one);await sync(skip,one);
  settings.authorMode=true;
  write(root,b,'next');
  const two=await publish();
  assert.equal(assets.get('early-2/part-1').toString(),'next');
  assert.equal(assets.get('early-2/part-1.enc').length,32);
  assert.deepEqual(releases['early-2'].sources,['early-1']);
  assert.deepEqual(await sync(user,two),[32]);
  fs.unlinkSync(path.join(root,a));
  write(user,a,'my changes');write(user,'saves/world/level.dat','world');
  write(user,'config/iris.properties','personal');
  const three=await publish();
  assert(!assets.has('early-3/part-1.enc'));assert(!assets.has('early-3/part-1'));
  assert.deepEqual(await sync(user,three),[]);
  assert(!fs.existsSync(path.join(user,a)));
  const backup=path.join(user,'.villagers/backup');
  assert.equal(fs.readFileSync(path.join(backup,fs.readdirSync(backup)[0],a),'utf8'),'my changes');
  assert.equal(fs.readFileSync(path.join(user,'saves/world/level.dat'),'utf8'),'world');
  assert.equal(fs.readFileSync(path.join(user,'config/iris.properties'),'utf8'),'personal');
  assert.deepEqual(await sync(skip,three),[32]);assert(!fs.existsSync(path.join(skip,a)));
  await assert.rejects(pack.deleteEarly('early-1'),/Удаление/);
  const fresh=path.join(dir,'fresh');
  assert.deepEqual((await sync(fresh,three)).sort(),[32,61]);
  assert.deepEqual(await sync(fresh,three),[]);
  ignoreRange=true;
  const fallback=path.join(dir,'fallback');
  assert.equal((await sync(fallback,three)).length,2);
  for(const d of [fresh,user,skip,fallback]){
    for(const n of [core,b,c])assert.deepEqual(fs.readFileSync(path.join(d,n)),fs.readFileSync(path.join(root,n)));
    assert(!fs.existsSync(path.join(d,a)));
  }
  const bad=structuredClone(three);bad.files[0].from='../foreign';
  await assert.rejects(sync(fresh,bad),/Неверная ссылка/);
  const asset=assets.get('early-2/part-1.enc');asset[0]^=1;
  await assert.rejects(sync(path.join(dir,'damaged'),three));
  assert.deepEqual(delta.estimate(three.files,two),{first:false,count:0,bytes:0});
});
test('migration and interrupted upload reuse authenticated records',()=>{
  const files=[{path:'mods/a.jar',size:1,sha1:sha('a')}],key=crypto.randomBytes(32);
  const old={schema:1,files:structuredClone(files)};
  const [part]=delta.plan(files,old,null,'early-8',key,sky.groups);
  const bytes=delta.encode(part,Buffer.from('a'),key);
  const [again]=delta.plan(old.files,old,null,'early-8',key,sky.groups,part);
  assert.strictEqual(delta.encode(again,Buffer.from('a'),key,bytes),bytes);
});
