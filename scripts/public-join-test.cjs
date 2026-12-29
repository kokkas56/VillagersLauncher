const assert=require('node:assert/strict');
const net=require('node:net');
const {once}=require('node:events');
const {setTimeout:wait}=require('node:timers/promises');
const {gate}=require('../electron/joinGate.cjs');
const {route}=require('../electron/publicJoin.cjs');
const fields=[{name:'local_port',value:'25576'},{name:'local_ip',value:'127.0.0.1'}];
const t={id:'a',tunnel_type:'minecraft-java',port_type:'tcp',port_count:1,agent_config:{fields}};
assert.equal(route({tunnels:[t]}),'a');
assert.equal(route({tunnels:[t,t]}),null);
assert.equal(route({tunnels:[t],pending:[{}]}),null);
fields[0].value='25565';
assert.equal(route({tunnels:[t]}),null);
function packet(...items){
  const payload=Buffer.concat(items.map(i=>Buffer.from(i)));
  return Buffer.concat([Buffer.of(payload.length),payload]);
}
const hand=intent=>packet([0,255,5,3],'abc',[99,221,intent]);
const join=name=>Buffer.concat([hand(2),packet([0,name.length],name,Buffer.alloc(16))]);
async function test(){
  let count=0,current;
  const host=net.createServer(s=>{count++;s.on('error',()=>{});s.pipe(s);});
  host.listen(0,'127.0.0.1');await once(host,'listening');
  const g=gate({target:host.address().port,port:0,notify:r=>current=r,blocked:p=>p.name==='Admin',timeout:650});
  try{
    const port=await g.listen();
    function open(){const s=net.connect(port,'127.0.0.1');s.on('error',()=>{});return s;}
    let s=open();
    s.write(Buffer.concat([hand(1),Buffer.of(1,0)]));
    await once(s,'data');s.destroy();
    assert.equal(count,0);
    s=open();s.write(join('Admin'));await once(s,'close');assert.equal(count,0);
    s=open();const login=join('Fenix');
    s.write(login.subarray(0,5));await wait(30);s.write(login.subarray(5));
    for(let i=0;!current&&i<40;i++)await wait(10);
    assert.equal(current.name,'Fenix');assert.equal(count,0);
    const id=current.id;
    assert.equal(g.decide('stale',true),false);
    g.decide(id,true);
    const [data]=await once(s,'data');assert.deepEqual(data,login);
    assert.equal(count,1);s.destroy();
    await wait(1550);
    s=open();s.write(login);
    for(let i=0;!current&&i<40;i++)await wait(10);
    assert.notEqual(current.id,id);assert.equal(g.decide(id,true),false);
    g.decide(current.id,false);await once(s,'close');assert.equal(count,1);
    await wait(1550);
    s=open();s.write(login);await once(s,'close');assert.equal(count,1);
    console.log('Public join: route, ping, operator, split login, one-time approval, reject and timeout OK');
  }finally{g.close();host.close();}
}
const watchdog=setTimeout(()=>process.exit(1),15000);

const {provision,create}=require('../electron/publicJoin.cjs');
async function provisioning(){
  const controller=new AbortController();
  const secrets=new Map();
  const store={get:()=>({profileId:'one'}),getSecret:k=>secrets.get(k),setSecret:(k,v)=>secrets.set(k,v)};
  const tunnel={...t,agent_config:{fields:[{name:'local_port',value:'25576'}]}};
  const empty={agent_id:'agent',permissions:{is_self_managed:true},tunnels:[],pending:[]};
  const ready={...empty,tunnels:[tunnel]};
  const pending={...empty,pending:[{id:'a'}]};
  let creates=0,steps=[];
  const opts={store,agent:'agent',check:()=>controller.signal.throwIfAborted(),signal:controller.signal,
    delay:async()=>{},request:async(path,body)=>{
      if(path==='v1/agents/rundata')return steps.shift()||empty;
      assert.equal(path,'v1/tunnels/create');
      assert.deepEqual(body.ports,{type:'tunnel-type',details:'minecraft-java'});
      assert.equal(body.origin.data.agent_id,'agent');
      assert.deepEqual(body.origin.data.config.fields,[{name:'local_ip',value:'127.0.0.1'},{name:'local_port',value:'25576'}]);
      assert.equal(body.alloc,null);creates++;return {id:'a'};
    }};
  steps=[empty,empty,pending,ready];assert.equal(await provision(opts),'a');
  steps=[ready];assert.equal(await provision(opts),'a');
  steps=[pending,ready];assert.equal(await provision(opts),'a');
  steps=[{...empty,permissions:{is_self_managed:false}}];await assert.rejects(provision(opts));
  steps=[{...ready,tunnels:[t]}];await assert.rejects(provision(opts));
  assert.equal(creates,1);
  await assert.rejects(provision(opts),/ещё не выдал/);
  steps=[empty,ready];assert.equal(await provision(opts),'a');assert.equal(creates,2);
  controller.abort();await assert.rejects(provision(opts));assert.equal(creates,2);
  const api=create({store,server:{dir:()=>'/one',state:()=>'running'},encrypted:()=>true});
  api.serverState('running');assert.equal(api.status().phase,'off');
  assert.throws(()=>api.remember(true));
  console.log('Playit: creation, reuse, pending allocation, old permission, wrong port, timeout, cancellation, opt-in OK');
}
async function responses(){
  const {parseReply}=require('../electron/publicJoin.cjs');
  const reply=(status,data)=>parseReply(new Response(JSON.stringify(data),{status}),'v1/tunnels/create');
  await assert.rejects(reply(403,{status:'error',data:{type:'auth',message:'EmailMustBeVerified'}}),/Подтверди почту.*403/);
  await assert.rejects(reply(400,{status:'fail',data:'RequiresVerifiedAccount'}),/Подтверди почту.*400/);
  await assert.rejects(reply(429,{}),/частоту/);
  await assert.rejects(parseReply(new Response('bad gateway',{status:502}),'v1/tunnels/create'),/Сбой сервиса.*502/);
  assert.deepEqual(await reply(200,{status:'success',data:{id:'ok'}}),{id:'ok'});
  console.log('Playit HTTP errors and success OK');
}
async function existing(){
  const {normalize,checkAddress}=require('../electron/existingTunnel.cjs');
  const host='demo.tun.ply.gg';
  assert.equal(normalize('  DEMO.tun.ply.gg  '),host);
  for(const bad of ['https://playit.gg/account','a.tun.ply.gg:65536','a.tun.ply.gg:0','127.0.0.1','ply.gg.other.com','a..ply.gg','a.ply.gg/path'])assert.throws(()=>normalize(bad));
  require.cache[require.resolve('../electron/store.cjs')]={exports:{DATA_DIR:__dirname}};
  const {pingServer}=require('../electron/extras.cjs');
  const g=gate({port:0,target:1,notify:()=>{},blocked:()=>true,versionName:()=>'probe'});
  const port=await g.listen();
  try{
    const signal=new AbortController().signal;
    const resolve=async name=>{assert.equal(name,'_minecraft._tcp.'+host);return [{name:host+'.',port:18557}];};
    const ping=(address,timeout,name,token)=>{
      assert.equal(address,host+':18557');
      assert.equal(name,host);
      return pingServer('127.0.0.1:'+port,timeout,name,token);
    };
    await checkAddress(host,'probe',signal,ping,resolve);
    await checkAddress(host+':18557','probe',signal,ping,()=>assert.fail('explicit port'));
    await assert.rejects(checkAddress(host,'mismatch',signal,ping,resolve),/25576/);
    await assert.rejects(checkAddress(host,'probe',signal,async()=>({online:false}),resolve),/25576/);
    console.log('Existing Playit address: normalization, SRV, explicit port, loopback status, wrong server and offline OK');
  }finally{g.close();}
}
async function importTests(){
  const {agentKey,pickFile}=require('../electron/playitImport.cjs');
  const secret='cd'.repeat(32);
  assert.equal(agentKey('secret_key = "'+secret+'"\n'),secret);
  assert.equal(agentKey(secret),secret);
  for(const sample of ['123','VKS1-xxxx','agent.ply.gg','secret_key = "x"',''])assert.throws(()=>agentKey(sample));
  assert.equal(await pickFile({showOpenDialog:async()=>({canceled:true})}),null);
  const secrets=new Map(), profile={profileId:'a'};
  const store={RUNTIME_DIR:__dirname,get:()=>profile,getSecret:k=>secrets.get(k),setSecret:(k,v)=>secrets.set(k,v)};
  const tunnel={...t,display_address:'demo.tun.ply.gg',agent_config:{fields:[{name:'local_port',value:'25576'}]}};
  const data={agent_id:'one',tunnels:[tunnel],pending:[]};
  const server={state:()=> 'stopped',dir:()=>'/demo'};
  const client=create({store,server,notify:()=>{},encrypted:()=>true,request:async(path,body,signal,key)=>{
    assert.equal(path,'v1/agents/rundata');assert.equal(key,secret);return data;
  }});
  if(client.status().supported){
    await assert.rejects(client.importAgent({secret,address:'wrong.ply.gg'}),/не совпал/);
    assert.equal(secrets.size,0);
    data.tunnels.push(tunnel);
    await assert.rejects(client.importAgent({secret}),/несколько/);data.tunnels.pop();
    const res=await client.importAgent({secret,address:tunnel.display_address,auto:true});
    assert(res.auto);assert.equal(res.linked,tunnel.display_address);assert(!JSON.stringify(res).includes(secret));
    profile.profileId='b';assert.equal(client.status().linked,null);assert(!client.status().auto);
    profile.profileId='a';client.remember(false);assert(!client.status().auto);client.remember(true);
    server.state=()=> 'running';tunnel.display_address='changed.tun.ply.gg';client.serverState('running');
    await wait(10);assert.equal(client.status().phase,'error');assert(client.status().error.includes('не совпал'));
    client.forgetAgent();assert(!client.status().auto);assert(!client.status().linked);
    assert(!JSON.stringify([...secrets.values()]).includes(secret));
  }
  console.log('Existing agent: key parsing, isolation, redaction, pinned route and local unlink OK');
}
responses().then(importTests).then(existing).then(provisioning).then(test).finally(()=>clearTimeout(watchdog));
