const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs'),os=require('os'),path=require('path');
const files=require('../electron/team-files.cjs'),github=require('../electron/team-github.cjs');
const setup=require('../electron/team.cjs');
test('Windows login opens only GitHub and recognizes split device prompts once',async()=>{
  const {PassThrough}=require('node:stream');
  const stream=new PassThrough(),calls=[],handlers={};
  const remote={login:async onCode=>{
    require('../electron/gh-binary.cjs').watchLogin(stream,onCode);
    stream.write('! First copy your one-time code: ABCD-');
    stream.write('2345\nOpen this URL to continue in your web browser: https://example.invalid');
    stream.end('! First copy your one-time code: WXYZ-9876\n');
    return 'alice';
  }};
  setup({handle:(k,v)=>handlers[k]=v,remote,store:{profiles:{current:'forge'},get:()=>({sky:true})},
    copy:c=>calls.push(c),shell:{openExternal:async u=>calls.push(u)},
    window:()=>({isDestroyed:()=>false,webContents:{send:(event,c)=>calls.push([event,c])}})});
  assert.equal(await handlers['team:login'](),'alice');
  assert.deepEqual(calls,['ABCD-2345',['team-login','ABCD-2345'],'https://github.com/login/device',['team-login',null]]);
});
const fixture=t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nys-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const root=path.join(dir,'source'),data=path.join(dir,'data');
  function write(p,s){const abs=path.join(root,p);fs.mkdirSync(path.dirname(abs),{recursive:true});fs.writeFileSync(abs,s);}
  write('mods/notyourspace-1.20.1-fixture.jar','empty fixture');
  write('config/ftbquests/quest.snbt','before');
  write('saves/world/level.dat','private');
  write('config/iris.properties','private');
  write('config/fancymenu/token.txt','private');
  write('shaderpacks/personal.txt','private');
  write('.villagers/state.json','private');
  return {dir,root,data,write};
};
test('paths, forbidden files, identity, tampering and duplicates',t=>{
  for(const p of ['../mods/x.jar','mods/../x.jar','config/server.properties','mods/test.cmd','mods/C:evil.jar','mods/CON.jar','saves/test','kubejs/.git/HEAD','config/fancymenu/password.txt','shaderpacks/selection.txt'])assert(!files.allowed(p),p);
  const {root}=fixture(t),p='config/ftbquests/quest.snbt';
  const f={path:p,old:null,sha:files.hash('before'),size:6};
  const b=files.encode(root,81,'title','note',[f]);
  assert.throws(()=>files.decode(b,82));
  assert.throws(()=>files.decode(files.encode(root,81,'a','b',[f,f]),81));
  b[b.length-1]^=1;
  assert.throws(()=>files.decode(b,81));
});
test('personal issue, join, identity, name, usage, reissue and removal with simulated accounts',async()=>{
  const secrets={},user={id:81,login:'alice',type:'User'},owner={id:19,login:'kokkas56'};
  let me=owner;
  const shared={private:true,full_name:github.shared,permissions:{push:true}};
  const repo=github.personal(user.id),ops=[],activity=[];
  let r;
  const store={get:()=>({authorMode:me===owner}),setSecret:(k,v)=>secrets[k]=v,getSecret:k=>secrets[k]};
  let version=1;
  const keys=[null,Buffer.alloc(32,1),Buffer.alloc(32,2)];
  const cache=Object.keys(require.cache);
  for(const name of ['store','net']){
    const file=require.resolve('../electron/'+name+'.cjs');
    require.cache[file]={exports:store};
  }
  const {encrypt,decrypt}=require('../electron/early.cjs');
  for(const f of Object.keys(require.cache))if(!cache.includes(f))delete require.cache[f];
  const early={encrypt,decrypt,keys:async()=>{},releases:async()=>[{version,tag:'early-'+version}],keyFor:async()=>keys[version],
    redeem:async code=>{assert.equal(code,'VKV-'+version+'-'+keys[version].toString('base64url'));(secrets.earlyCodes??=[]).push(code);}};
  let branchCreated=false,uploaded=false;
  const gh=github.service(store,async args=>{
    if(args[0]==='release'){
      assert.equal(args[args.indexOf('--target')+1],'b'.repeat(40));
      assert.equal(args[args.indexOf('--repo')+1],repo);
      uploaded=true;return;
    }
    if(args[1]==='list')return JSON.stringify([{name:repo.split('/')[1],description:r.description,isPrivate:true}]);
    assert(args.includes('--private'));
    r={...shared,full_name:repo,description:args.at(-1)};
  },async(url,method='GET',body)=>{
    ops.push([url,method]);
    if(url==='user')return me;
    if(url==='users/alice'||url==='user/81')return user;
    if(url==='repos/'+github.shared)return shared;
    if(url==='repos/'+repo+'/git/ref/heads/dev-81'){
      if(!branchCreated)throw Object.assign(Error(),{status:404});
      return {ref:'refs/heads/dev-81'};
    }
    if(url==='repos/'+repo+'/branches/main')return {commit:{sha:'a'.repeat(40)}};
    if(url==='repos/'+repo+'/git/refs'&&method==='POST'){
      assert.equal(body.ref,'refs/heads/dev-81');assert.equal(body.sha,'a'.repeat(40));
      branchCreated=true;return {};
    }
    if(url.startsWith('repos/'+repo+'/contents/proposals/')&&method==='PUT'){
      assert.equal(body.branch,'dev-81');
      const json=Buffer.from(body.content,'base64').toString();
      assert(!json.includes(secrets['team-access']));
      assert.equal(JSON.parse(json).files[0].path,'mods/a.jar');
      return {commit:{sha:'b'.repeat(40)}};
    }
    if(url==='repos/'+repo){
      if(!r)throw Object.assign(Error(),{status:404});
      if(method==='PATCH')Object.assign(r,body);
      return r;
    }
    if(url.includes('invitations'))return [];
    if(url.includes('issues')){
      if(method==='POST')activity.push({...body,user,number:4,updated_at:new Date().toISOString()});
      return activity;
    }
    if(url.includes('/collaborators/')||url.endsWith('actions/permissions'))return;
    throw Error(url);
  },early);
  const first=await gh.issue({name:'Дизайнер',login:'alice'});
  assert(branchCreated);
  assert.equal(ops.filter(([u,m])=>u.includes('/collaborators/')&&m==='PUT').length,2);
  assert(!r.description.includes(first.code));
  me=user;
  await assert.rejects(gh.access('VKF-bad',true));
  await assert.rejects(gh.access('NYD-81-'+'F'.repeat(64),true));
  assert(!secrets.earlyCodes);
  assert.equal((await gh.access(first.code,true)).name,'Дизайнер');
  await gh.upload(await gh.access(),false,'title','note',__filename,'nys-'+'a'.repeat(24),[{path:'mods/a.jar'}]);
  assert(uploaded);
  assert.equal(secrets.earlyCodes.length,1);
  assert(!r.description.includes(keys[1].toString('base64url')));
  await assert.rejects(gh.issue({name:'admin',login:'alice'}));
  me=owner;
  await gh.edit({id:81,name:'Алиса'});
  version=2;
  assert.equal(await gh.distribute(2),1);
  me=user;
  assert.equal((await gh.access()).v,2);
  await gh.access();
  assert.equal(secrets.earlyCodes.length,2);
  me=owner;
  const [member]=await gh.members();
  assert.equal(member.by,'alice');assert.equal(member.name,'Алиса');
  const second=await gh.issue({name:'Алиса',login:'alice'});
  assert.notEqual(first.code,second.code);
  assert.equal(ops.filter(([url,method])=>method==='POST'&&url.endsWith('git/refs')).length,1);
  assert.throws(()=>github.verify(r,user,first.code));
  assert.throws(()=>github.verify(r,owner,second.code));
  await gh.edit({id:81,revoke:true});
  assert.equal(await gh.distribute(),0);
  assert(!JSON.parse(r.description).grant);
  assert.throws(()=>github.verify(r,user,second.code));
  assert.equal(ops.filter(([u,m])=>u.includes('/collaborators/')&&m==='DELETE').length,2);
});
test('separate edits, author review, conflicts, backup, approved merge and no public publish',async t=>{
  const {root,data,write}=fixture(t);
  const handlers={},rows=[],assets={},me={id:81,login:'alice',owner:false};
  const remote={access:async()=>({...me}),inbox:async()=>rows,upload:async(u,team,title,summary,file,tag)=>{
    const b=fs.readFileSync(file),hash=files.hash(b);
    rows.push({uid:u.id,by:u.login,tag,hash,title,summary,size:b.length,team});
    assets[hash]=b;
  },download:async r=>assets[r.hash]};
  const store={profiles:{current:'forge'},DATA_DIR:data,get:()=>({sky:true,gameDir:root,authorMode:me.owner,authorSourceDir:root}),getSecret:()=>true};
  setup({handle:(k,v)=>handlers[k]=v,store,pack:{checkToken:async()=>true},lock(){},unlock(){},window:()=>null,dialog:{showMessageBox:async()=>({response:0})},remote});
  const call=(k,d)=>handlers['team:'+k](d);
  const work=await call('create');
  const quest='config/ftbquests/quest.snbt';
  assert(!fs.existsSync(path.join(work,'saves')));assert(!fs.existsSync(path.join(work,'config/iris.properties')));
  assert(!fs.existsSync(path.join(work,'shaderpacks/personal.txt')));
  fs.writeFileSync(path.join(work,quest),'after');
  const a=await call('scan');assert.equal(a.length,1);
  await call('send',{title:'Квесты',team:false,files:a});
  fs.writeFileSync(path.join(work,'mods/new.jar'),'fixture');
  await call('send',{title:'Мод',team:true,files:await call('scan')});
  assert.equal(rows[0].team,false);assert.equal(rows[1].team,true);
  assert.deepEqual(await call('scan'),[]);
  const ids=rows.map(r=>r.hash);
  await assert.rejects(call('inspect',{ids,mode:'merge'}),/автор/);
  me.id=19;me.owner=true;
  const authorWork=await call('create');
  await call('inspect',{ids,mode:'test'});
  assert.equal(fs.readFileSync(path.join(authorWork,quest),'utf8'),'after');
  assert.equal(fs.readFileSync(path.join(root,quest),'utf8'),'before');
  await assert.rejects(call('inspect',{ids,mode:'merge'}),/Codex/);
  const {review}=await call('inspect',{ids,mode:'review'});
  const {key}=files.read(path.join(review,'request.json'));
  files.save(path.join(review,'decision.json'),{approved:true,key,summary:'test'});
  await assert.rejects(call('inspect',{ids:ids.slice(0,1),mode:'merge'}),/Codex/);
  write(quest,'conflict');
  await assert.rejects(call('inspect',{ids,mode:'merge'}),/Конфликт/);
  assert(!fs.existsSync(path.join(root,'mods/new.jar')));
  write(quest,'before');
  const r=await call('inspect',{ids:ids.reverse(),mode:'merge'});
  assert.equal(fs.readFileSync(path.join(r.backup,'original',quest),'utf8'),'before');
  assert.equal(fs.readFileSync(path.join(root,quest),'utf8'),'after');
  assert((await call('list')).rows.every(r=>r.status==='merged'));
});
test('same-file conflicts and rollback',t=>{
  const {root,dir}=fixture(t);
  const a={path:'mods/x.jar',old:null,sha:files.hash('one'),bytes:Buffer.from('one')};
  const b={...a,sha:files.hash('two'),bytes:Buffer.from('two')};
  assert.throws(()=>files.plan(root,[{files:[a,b]}]),/Конфликт/);
  assert.throws(()=>files.apply(root,path.join(dir,'backup'),[a,b]));
  assert(!fs.existsSync(path.join(root,a.path)));
});
test('update preserves pending and sent work, asks on overlaps and rebases chosen text',async t=>{
  const {root,data,write}=fixture(t),w=files.workspace(data,99);
  await w.create(root,1);
  const quest='config/ftbquests/quest.snbt',local=path.join(w.work,quest);
  fs.writeFileSync(local,'unpublished');
  w.mark(await w.changes());
  fs.writeFileSync(path.join(w.work,'mods/local.jar'),'pending');
  write('mods/new.jar','upstream');
  await w.update(root,2);
  assert.equal(fs.readFileSync(local,'utf8'),'unpublished');
  assert.equal(fs.readFileSync(path.join(w.work,'mods/new.jar'),'utf8'),'upstream');
  assert.deepEqual((await w.changes()).map(x=>x.path),['mods/local.jar']);
  write(quest,'official');
  const {conflicts:[c]}=await w.update(root,3);
  assert.equal(w.version(),2);
  assert.equal(c.variants[0].text,'unpublished');
  assert.equal(c.variants[1].text,'official');
  await w.update(root,3,{[c.id]:{text:'combined'}});
  assert.equal(w.version(),3);
  assert.equal(fs.readFileSync(local,'utf8'),'combined');
  assert.equal((await w.changes()).find(f=>f.path===quest).old,files.hash('official'));
});
test('choose text from two authors, invalidate edits after disk changes, select one binary',t=>{
  const {root,write}=fixture(t);
  const make=(path,text,old=null)=>({path,old,bytes:Buffer.from(text),size:text.length,sha:files.hash(text)});
  const p='config/ftbquests/quest.snbt',jar='mods/mod.jar';
  const items=['alice','bob'].map(by=>({by,title:by,hash:files.hash(by),files:[make(p,by,files.hash('before')),make(jar,by)]}));
  const [a,b]=files.plan(root,items,{}).conflicts;
  assert(a.canEdit&&!b.canEdit);
  const choices={[a.id]:{text:'alice+bob'},[b.id]:{index:2}};
  const result=files.plan(root,items,choices);
  assert(!result.conflicts.length);
  assert.equal(result.changes[0].bytes.toString(),'alice+bob');
  assert.equal(result.changes[1].bytes.toString(),'bob');
  assert.notEqual(result.key,files.plan(root,items,{...choices,[a.id]:{index:1}}).key);
  write(p,'changed');
  assert.equal(files.plan(root,items,choices).conflicts.length,1);
});

test('release removes a locally edited file and collides with a new mod',async t=>{
  const {root,data,write}=fixture(t),w=files.workspace(data,101);
  await w.create(root,5);
  const quest='config/ftbquests/quest.snbt',mod='mods/new.jar';
  fs.writeFileSync(path.join(w.work,quest),'my quest');
  fs.unlinkSync(path.join(root,quest));
  fs.writeFileSync(path.join(w.work,mod),'my mod');
  write(mod,'official');
  write('mods/added.jar','added');
  const {conflicts}=await w.update(root,6);
  assert.equal(conflicts.length,2);
  assert.equal(w.version(),5);
  assert(!fs.existsSync(path.join(w.work,'mods/added.jar')));
  const choices=Object.fromEntries(conflicts.map(c=>[c.id,{index:c.path===quest?0:1}]));
  await w.update(root,6,choices);
  assert.equal(fs.readFileSync(path.join(w.work,quest),'utf8'),'my quest');
  assert.equal(fs.readFileSync(path.join(w.work,mod),'utf8'),'official');
  const backups=path.join(w.dir,'backups');
  assert.equal(fs.readFileSync(path.join(backups,fs.readdirSync(backups)[0],'original',mod),'utf8'),'my mod');
  assert.deepEqual((await w.changes()).map(f=>f.path),[quest]);
});
test('archive only shipped previews and stop stale sends',async t=>{
  const {root,data}=fixture(t),handlers={},me={id:81,owner:false,v:5};
  const repo='kokkas56/NotYourSpace-team';
  const rows=['nys-6dcc41b33602ef29820fd4fc','nys-c1551592e711e02c6781c46c','new'].map(tag=>({repo,tag,hash:tag}));
  const store={profiles:{current:'forge'},DATA_DIR:data,get:()=>({sky:true,gameDir:root}),getSecret:()=>true};
  setup({handle:(k,v)=>handlers[k]=v,store,lock(){},unlock(){},remote:{access:async()=>me,inbox:async()=>rows}});
  await handlers['team:create']();
  me.v=6;
  const state=await handlers['team:list']();
  assert.equal(state.latest,6);
  assert.equal(state.version,5);
  assert.deepEqual(state.rows.map(r=>r.status),['archived','archived','']);
  await assert.rejects(handlers['team:send']({}),/Вышла новая версия/);
});
test('private dev releases: multi-author update, conflict, mod and shader deletion, owner review',async t=>{
  const {root,data,write}=fixture(t);
  const repo='kokkas56/NotYourSpace-team';
  const quest='config/ftbquests/quest.snbt',mod='mods/remove.jar',shader='shaderpacks/example.zip';
  write(mod,'old');write(shader,'old');
  const handlers={},rows=[],assets=new Map();
  let uid=11,access=true;
  const remote={access:async()=>{if(!access)throw Error('revoked');return {id:uid,login:'p'+uid,owner:uid===99,v:7};},
    inbox:async()=>[...rows].reverse(),download:async r=>assets.get(r.hash),
    upload:async(u,team,title,summary,file,tag)=>{
      assert(team);assert.equal(tag,'nys-dev-'+String(rows.length+1).padStart(6,'0'));
      const b=fs.readFileSync(file),hash=files.hash(b);
      rows.push({uid:u.id,by:u.login,tag,hash,title,summary,size:b.length,dev:rows.length+1,repo});
      assets.set(hash,b);
    }};
  const store={DATA_DIR:data,profiles:{current:'forge'},get:()=>({sky:true,gameDir:root,authorMode:uid===99,authorSourceDir:root}),getSecret:()=>access};
  setup({handle:(k,v)=>handlers[k]=v,store,pack:{checkToken:async()=>true},lock(){},unlock(){},window:()=>null,dialog:{showMessageBox:async()=>({response:0})},remote});
  const call=(k,d)=>handlers['team:'+k](d);
  const publish=async()=>call('send',{publish:true,title:'Обновление',files:await call('scan')});
  const a=await call('create');uid=22;const b=await call('create');uid=33;const c=await call('create');
  uid=11;
  fs.unlinkSync(path.join(a,mod));fs.writeFileSync(path.join(a,quest),'v1');
  await publish();assert.equal((await call('preview')).number,1);
  uid=22;fs.writeFileSync(path.join(b,quest),'local');
  await assert.rejects(publish(),/новый командный/);
  const conflict=await call('sync',{});
  assert.equal(conflict.conflicts.length,1);assert(fs.existsSync(path.join(b,mod)));
  await call('sync',{[conflict.conflicts[0].id]:{index:0}});
  assert.equal(fs.readFileSync(path.join(b,quest),'utf8'),'local');
  fs.unlinkSync(path.join(b,shader));await publish();
  uid=33;
  assert.equal((await call('sync',{})).dev,2);
  assert(!fs.existsSync(path.join(c,shader)));assert(!fs.existsSync(path.join(c,mod)));
  assert.equal(fs.readFileSync(path.join(c,quest),'utf8'),'local');
  assert.deepEqual(await call('scan'),[]);
  assert(fs.existsSync(path.join(root,shader)));
  const ids=rows.map(r=>r.hash);
  await assert.rejects(call('inspect',{mode:'merge',ids}),/автор/);
  uid=99;
  const {review}=await call('inspect',{mode:'review',ids});
  const {key}=files.read(path.join(review,'request.json'));
  files.save(path.join(review,'decision.json'),{key,approved:true});
  await call('inspect',{mode:'merge',ids});
  assert(!fs.existsSync(path.join(root,mod)));assert(!fs.existsSync(path.join(root,shader)));
  assert.equal(fs.readFileSync(path.join(root,quest),'utf8'),'local');
  assert(fs.existsSync(path.join(root,'saves/world/level.dat')));
  uid=33;rows.pop();await assert.rejects(call('sync',{}),/История/);
  access=false;assert.equal(await call('preview'),null);await assert.rejects(call('scan'),/revoked/);
});
test('shared GitHub preview only exposes private numbered prereleases with matching uploader',async()=>{
  const {service,shared}=require('../electron/team-github.cjs');
  const release={tag_name:'nys-dev-000001',prerelease:true,author:{login:'dev',id:7},published_at:'2026-01-01',assets:[{name:'proposal.bin',digest:'sha256:'+'1'.repeat(64),uploader:{id:7},size:22}]};
  const calls=[];
  const svc=service({getSecret:()=>null},async()=>{},async url=>{
    calls.push(url);
    if(url==='user')return {id:1,login:'kokkas56'};
    if(url==='repos/'+shared)return {full_name:shared,private:true,permissions:{push:true}};
    if(url==='repos/'+shared+'/releases?per_page=100')return [release,{...release,draft:true},{...release,prerelease:false},{...release,author:{id:8}}];
    throw Error('unexpected request');
  });
  assert.equal(await svc.previewAccess(false),null);assert.equal(calls.length,0);
  const rows=await svc.inbox(await svc.previewAccess(true),true);
  assert.equal(rows.length,1);assert.equal(rows[0].dev,1);assert.equal(rows[0].repo,shared);
});
test('two simultaneous publishers compete for one version and the second can retry without losing edits',async t=>{
  const {root,data}=fixture(t),rows=[],assets=new Map();
  let arrived=0,release;
  const barrier=new Promise(r=>release=r);
  function member(id){
    const handlers={};
    const remote={access:async()=>({id,login:'p'+id,v:1,owner:false}),inbox:async()=>rows.slice(),download:async r=>assets.get(r.hash),
      upload:async(u,team,title,summary,file,tag)=>{
        if(++arrived===2)release();
        await barrier;
        if(rows.some(r=>r.tag===tag))throw Error('duplicate release');
        const b=fs.readFileSync(file),hash=files.hash(b);
        assets.set(hash,b);
        rows.push({uid:id,by:u.login,tag,hash,title,summary,size:b.length,dev:rows.length+1,repo:'kokkas56/NotYourSpace-team'});
      }};
    setup({handle:(k,v)=>handlers[k]=v,remote,store:{DATA_DIR:data,profiles:{current:'forge'},get:()=>({sky:true,gameDir:root}),getSecret:()=>true},
      lock(){},unlock(){},window:()=>null,dialog:{showMessageBox:async()=>({response:0})}});
    return (k,d)=>handlers['team:'+k](d);
  }
  const peers=[member(70),member(71)],third=member(72);
  for(const [i,call] of peers.entries())fs.writeFileSync(path.join(await call('create'),'mods','author'+i+'.jar'),'fixture'+i);
  const send=async call=>call('send',{publish:true,title:'Обновление',files:await call('scan')});
  const result=await Promise.allSettled(peers.map(send));
  const second=result.findIndex(r=>r.status==='rejected');
  assert.equal(rows.length,1);assert.match(result[second].reason.message,/Другой участник/);
  await peers[second]('sync',{});await send(peers[second]);
  const dir=await third('create');await third('sync',{});
  for(let i=0;i<2;i++)assert.equal(fs.readFileSync(path.join(dir,'mods','author'+i+'.jar'),'utf8'),'fixture'+i);
  assert.equal(rows.length,2);
});
