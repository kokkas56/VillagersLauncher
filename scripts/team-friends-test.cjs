const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const setup=require('../electron/team.cjs'),files=require('../electron/team-files.cjs'),friends=require('../electron/team-friends.cjs');
const key=crypto.randomBytes(32),id='abc123',code='VKF-'+id+'-'+key.toString('base64url');
const master={id,check:crypto.createHmac('sha256',key).update('vk-early-check').digest('hex').slice(0,16)};
const store={profiles:{current:'forge'},get:()=>({sky:true,authorMode:false}),getSecret:k=>k==='earlyCodes'?[code]:null};
const net={};
for(const [name,exports] of Object.entries({net,store}))require.cache[require.resolve('../electron/'+name+'.cjs')]={exports,loaded:true};
const early={...require('../electron/early.cjs'),keys:async()=>({master,releases:{'early-9':{version:9,mid:id}}}),masterNow:()=>({id,key:key.toString('base64url')})};
test('only current friend code grants guest access',()=>{
  assert(friends.identity(store,early,master));
  for(const raw of [code.replace('VKF','VKM'),code.replace('VKF','VKV'),code.replace(id,'old'),'VKF-'+id+'-'+crypto.randomBytes(32).toString('base64url')])
    assert(!friends.identity({getSecret:()=>[raw]},early,master));
});
test('private preview to encrypted public mirror to separate guest game without CLI',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nys-friend-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const content=Buffer.from('test-mod-private'),file='mods/test.jar';
  fs.mkdirSync(path.join(dir,'mods'));
  fs.writeFileSync(path.join(dir,file),content);
  const blob=files.encode(dir,123,'Private title','',[{path:file,old:null,sha:files.hash(content),size:content.length}],1);
  const row={title:'Private title',uid:123,dev:1,size:blob.length,hash:files.hash(blob),repo:'kokkas56/NotYourSpace-team'};
  let cfg,encrypted,accepted=false;
  const releases=[];
  async function request(url,method,body){
    if(url.endsWith('/friends-channel.json')){
      assert(url.startsWith('repos/'+row.repo+'/'));
      if(method==='PUT'){cfg=body;return;}
      if(!cfg)throw Object.assign(Error(),{status:404});
      return cfg;
    }
    if(url.endsWith('/'+row.repo))return {private:true,full_name:row.repo,permissions:{admin:true}};
    if(url.startsWith('user/repository_invitations?'))return [{id:1,repository:{full_name:friends.repo}}];
    if(url==='user/repository_invitations/1'){accepted=true;return;}
    if(url==='repos/'+friends.repo)return {full_name:friends.repo,permissions:{push:true}};
    if(url.includes('/releases?'))return releases;
    throw Error(url);
  }
  async function run(args){
    encrypted=fs.readFileSync(args[3]);
    const author={id:123,login:'alice'};
    releases.push({author,tag_name:args[2],body:args.at(-1),prerelease:true,assets:[{name:'update.enc',size:encrypted.length,uploader:author}]});
  }
  const pub=friends.publisher({request,early,run,download:async()=>blob});
  await pub.setup(true);
  assert(!Buffer.from(cfg.content,'base64').toString().includes(key.toString('base64url')));
  await pub.mirror({owner:false},[row],dir);
  await pub.mirror({owner:false},[row],dir);
  assert(accepted);assert.equal(releases.length,1);assert(!encrypted.includes(content));assert(!JSON.stringify(releases).includes(row.title));
  net.fetchRaw=async url=>{
    assert(url.includes(friends.repo));
    return url.includes('/releases?')?Response.json(releases):new Response(encrypted);
  };
  const handlers={};
  store.DATA_DIR=dir;
  const pack={readState:()=>({version:9})};
  const w=files.workspace(dir,'friends-'+id);
  fs.mkdirSync(path.join(w.mirror,'mods'),{recursive:true});
  fs.writeFileSync(path.join(w.mirror,'mods/notyourspace-1.20.1-test.jar'),'base');
  setup({handle:(k,v)=>handlers[k]=v,store,early,pack,remote:{access:async()=>{throw Error('developer required');}},
    lock(){},unlock(){},window(){},dialog:{showMessageBox:async()=>({response:0})},play:dir=>dir});
  const call=k=>handlers['team:'+k]();
  assert.equal((await call('preview')).number,1);
  assert.equal((await call('list')).friend,true);
  await assert.rejects(call('send'),/доступ разработчика/);
  await call('create');
  encrypted[10]^=1;
  await assert.rejects(call('sync'));
  assert(!fs.existsSync(path.join(w.work,file)));
  encrypted[10]^=1;
  assert.equal((await call('sync')).dev,1);
  assert.equal(await call('play'),w.work);
  assert.deepEqual(fs.readFileSync(path.join(w.work,file)),content);
  assert(!fs.existsSync(path.join(w.mirror,file)));
});
