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
test().finally(()=>clearTimeout(watchdog));
