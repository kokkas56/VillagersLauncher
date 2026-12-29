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
provisioning().then(test).finally(()=>clearTimeout(watchdog));
