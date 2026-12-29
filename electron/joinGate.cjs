const net = require('node:net');
const {randomUUID} = require('node:crypto');

// A status ping never reaches the offline-mode server. Only a complete login can be approved.
function number(b, p) {
  let v=0;
  for(let i=0;i<5;i++){
    if(p>=b.length) return null;
    const c=b[p++];
    v+=(c&127)*2**(7*i);
    if(c<128){ if((i>0 && c===0)||v>0xffffffff) throw Error('varint'); return [v,p]; }
  }
  throw Error('varint');
}
function packet(b, pos) {
  const size=number(b,pos);
  if(!size) return null;
  const [len,start]=size;
  if(len<1 || len>4096) throw Error('size');
  if(start+len>b.length) return null;
  return [b.subarray(start,start+len),start+len];
}
function inspect(b) {
  const h=packet(b,0);
  if(!h) return;
  const [head,end]=h;
  if(head[0]!==0) throw Error('handshake');
  const [version,next]=number(head,1);
  const [len,start]=number(head,next);
  if(start+len+3!==head.length) throw Error('host');
  const intent=head.at(-1);
  if(intent!==1 && intent!==2) throw Error('intent');
  const frame=packet(b,end);
  if(!frame) return;
  const [login,offset]=frame;
  if(login[0]!==0) throw Error('packet');
  if(intent===1){
    if(login.length!==1) throw Error('status');
    return {version,offset};
  }
  const [n,i]=number(login,1);
  const name=login.subarray(i,i+n).toString('utf8');
  if(n<1 || n>16 || i+n>login.length || !/^[a-zA-Z0-9_]+$/.test(name)) throw Error('name');
  if(version>=764 && i+n+16!==login.length) throw Error('uuid');
  return {name,uuid:login.subarray(i+n).toString('hex')};
}
function varint(n){
  const bytes=[];
  while(n>=128){bytes.push(128|(n&127));n>>>=7;}
  return Buffer.from([...bytes,n]);
}
function message(socket,obj){
  const json=Buffer.from(JSON.stringify(obj));
  const body=Buffer.concat([Buffer.of(0),varint(json.length),json]);
  socket.write(Buffer.concat([varint(body.length),body]));
}
function gate({target,port,notify,blocked,timeout=20000,versionName=()=>"SpaceLauncher"}){
  const sockets=new Set(), pending=new Map();
  let last=0;
  const server=net.createServer(s=>{
    sockets.add(s);
    s.on('error',()=>s.destroy());
    s.setTimeout(5000,()=>s.destroy());
    let buf=Buffer.alloc(0), id, ping=false, timer;
    function clear(){
      clearTimeout(timer);
      if(pending.delete(id)) notify(null);
    }
    s.on('close',()=>{sockets.delete(s);clear();});
    function read(chunk){
      if(buf.length+chunk.length>16384) return s.destroy();
      buf=Buffer.concat([buf,chunk]);
      try{
        if(!ping){
          const info=inspect(buf);
          if(!info) return;
          if(info.name){
            s.pause(); s.off('data',read);
            s.setTimeout(0);
            if(pending.size || Date.now()-last<1500 || blocked(info)) return s.destroy();
            last=Date.now();
            id=randomUUID();
            timer=setTimeout(()=>s.destroy(),timeout);
            const expires=Date.now()+timeout;
            pending.set(id,allow=>{
              clear();
              if(!allow || s.destroyed || Date.now()>=expires || blocked(info)) return s.destroy();
              const upstream=net.connect({host:'127.0.0.1',port:target});
              sockets.add(upstream);
              upstream.on('error',()=>upstream.destroy());
              upstream.on('close',()=>{sockets.delete(upstream);s.destroy();});
              s.on('close',()=>upstream.destroy());
              upstream.write(buf);
              s.pipe(upstream).pipe(s);
            });
            notify({id,name:info.name,expires});
            return;
          }
          message(s,{version:{name:versionName(),protocol:info.version},description:{text:'Вход по подтверждению хозяина'},enforcesSecureChat:false});
          ping=true; buf=buf.subarray(info.offset);
        }
        if(buf.length>=10) {
          if(buf[0]!==9 || buf[1]!==1) return s.destroy();
          s.end(buf.subarray(0,10));
        }
      }catch{s.destroy();}
    }
    s.on('data',read);
  });
  server.maxConnections=48;
  return {
    listen:()=>new Promise((resolve,reject)=>{
      server.once('error',reject);
      server.listen(port,'127.0.0.1',()=>resolve(server.address().port));
    }),
    decide(id,allow){const fn=pending.get(id); if(!fn)return false;fn(allow===true);return true;},
    close(){server.close(); for(const s of sockets)s.destroy();pending.clear();}
  };
}
module.exports={gate,inspect};
