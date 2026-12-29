const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const {setTimeout:wait}=require('node:timers/promises');
const {gate}=require('./joinGate.cjs');
const PORT=25576;
const HASH='7b39d362b045b929e93c52a389172bfc0f323c4e0578255854391a9478d0b636';
const URL_AGENT='https://github.com/playit-cloud/playit-agent/releases/download/v2.1.1/playitd-windows-x86_64-signed.exe';
const KEY='playit:dedicated';
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
async function binary(dir,signal){
  fs.mkdirSync(dir,{recursive:true});
  const exe=path.join(dir,'playitd-2.1.1.exe');
  if(fs.existsSync(exe)&&digest(fs.readFileSync(exe))===HASH)return exe;
  const r=await fetch(URL_AGENT,{signal:AbortSignal.any([signal,AbortSignal.timeout(90000)])});
  if(!r.ok)throw Error('Не удалось скачать Playit с GitHub.');
  const bytes=Buffer.from(await r.arrayBuffer());
  if(digest(bytes)!==HASH)throw Error('Контрольная сумма Playit не совпала.');
  const tmp=exe+'.'+crypto.randomUUID();
  fs.writeFileSync(tmp,bytes,{flag:'wx'});
  fs.renameSync(tmp,exe);
  return exe;
}
async function api(route,body,signal,secret){
  const headers={'Content-Type':'application/json'};
  if(secret)headers.Authorization='Agent-Key '+secret;
  const r=await fetch('https://api.playit.gg/'+route,{method:'POST',redirect:'error',headers,body:JSON.stringify(body),signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])});
  if(!r.ok)throw Error('Playit недоступен. Проверь интернет и повтори.');
  const reply=await r.json();
  if(reply.status!=='success')throw Error('Playit отклонил запрос. Проверь привязку агента.');
  return reply.data;
}
function route(data){
  if(data.tunnels?.length!==1 || data.pending?.length)return null;
  const [t]=data.tunnels;
  const fields=t.agent_config?.fields||[];
  const field=name=>fields.find(f=>f.name===name)?.value;
  if(t.disabled_reason || t.port_count!==1 || t.port_type!=='tcp' || t.tunnel_type!=='minecraft-java' ||
    !['127.0.0.1','',undefined].includes(field('local_ip')) || field('local_port')!==String(PORT) ||
    ![undefined,'','none','off','false','disabled'].includes(field('proxy_protocol')))return null;
  return t.id;
}
function create({store,server,shell,notify,encrypted}){
  let active=null, state={phase:'off'};
  const status=()=>({...state,port:PORT,paired:!!store.getSecret(KEY),supported:process.platform==='win32'&&process.arch==='x64'});
  function stop(error){
    const s=active; active=null;
    state=error?{phase:'error',error}:{phase:'off'};
    if(!s)return;
    s.cancel.abort(); clearInterval(s.poll);
    s.child?.stdin.end();
    if(s.child && s.child.exitCode===null)s.child.kill();
    s.gate?.close(); s.cleanup?.(); notify(null);
  }
  async function run(s){
    const {signal}=s.cancel;
    const check=()=>{signal.throwIfAborted();if(server.state()!=='running')throw Error('Сервер остановлен.');};
    const dir=path.join(store.RUNTIME_DIR,'playit');
    let secret=store.getSecret(KEY);
    if(!secret){
      state={phase:'claim'};
      const code=crypto.randomBytes(5).toString('hex');
      s.link='https://playit.gg/claim/'+code;
      const deadline=Date.now()+300000;
      let first=true;
      while(true){
        check();
        const result=await api('claim/setup',{code,agent_type:'assignable',version:'playit 2.1.1'},signal);
        check();
        if(result==='UserRejected'||Date.now()>deadline)throw Error('Привязка отменена или истекло время.');
        if(result==='UserAccepted')break;
        if(first){first=false;await shell.openExternal(s.link);}
        await wait(1500,null,{signal});
      }
      let claim;
      for(let attempt=0;attempt<4;attempt++){
        try{claim=await api('claim/exchange',{code},signal);break;}
        catch(err){if(attempt===3)throw err;await wait(1500,null,{signal});}
      }
      check(); secret=claim.secret_key;
      if(!/^(?:[a-f0-9]{2}){16,256}$/i.test(secret))throw Error('Playit не выдал ключ.');
      store.setSecret(KEY,secret);
    }
    const data=await api('v1/agents/rundata',{},signal,secret);
    check();
    const id=route(data);
    if(!id){
      state={phase:'setup',existing:!!(data.tunnels?.length||data.pending?.length)};
      s.link=state.existing?'https://playit.gg/account/tunnels':'https://playit.gg/account/setup/new-tunnel?agent_id='+encodeURIComponent(data.agent_id);
      return;
    }
    state={phase:'download'};
    const exe=await binary(dir,signal);
    check();
    const base=server.dir();
    const props=fs.readFileSync(path.join(base,'server.properties'),'utf8');
    const target=Number(/^server-port=(\d+)\s*$/m.exec(props)?.[1]);
    if(!Number.isInteger(target)||target<1||target>65535||target===PORT)throw Error('Проверь порт сервера. Для входа зарезервирован 25576.');
    s.gate=gate({port:PORT,target,notify,blocked:({name,uuid})=>{
      try{
        const file=path.join(base,'ops.json');
        const ops=JSON.parse(fs.readFileSync(file,'utf8'));
        return server.state()!=='running'||ops.some(op=>op.name.toLowerCase()===name.toLowerCase()||op.uuid.replaceAll('-','').toLowerCase()===uuid);
      }catch{return true;}
    }});
    await s.gate.listen(); check();
    state={phase:'connecting'};
    // Isolated temporary file in the user's private temp directory. Never expose the key in argv or logs.
    const tmp=path.join(require('node:os').tmpdir(),'space-playit-'+crypto.randomUUID()+'.toml');
    s.cleanup=()=>{try{fs.unlinkSync(tmp);}catch{}};
    fs.writeFileSync(tmp,secret,{flag:'wx',mode:0o600});
    const child=s.child=spawn(exe,['--ipc','stdio','--secret-path',tmp,'--cert-dir',path.join(dir,'certs'),'--log-path',path.join(dir,'agent.log')],{cwd:dir,windowsHide:true,stdio:['pipe','pipe','ignore']});
    const fail=msg=>{if(active===s)stop(msg);};
    child.once('error',()=>fail('Не удалось запустить Playit.'));
    child.once('exit',()=>fail('Playit остановлен. Повтори подключение.'));
    child.stdin.on('error',()=>fail('Нет связи с Playit.'));
    const started=Date.now();
    let seq=0, last=started, ready=false;
    const poll=()=>{
      if(active!==s)return;
      if(server.state()!=='running'||Date.now()-last>15000||(!ready && Date.now()-started>60000))return fail('Нет связи с сервером или Playit.');
      child.stdin.write(JSON.stringify({ipc_version:3,request_id:++seq,request:{type:'get_state'}})+'\n');
    };
    s.poll=setInterval(poll,1500);
    createInterface({input:child.stdout}).on('line',line=>{
      if(active!==s)return;
      try{
        const msg=JSON.parse(line);
        if(msg.message_kind==='hello')return poll();
        const reply=msg.data?.response;
        if(reply?.type!=='state')return;
        last=Date.now();
        const life=reply.data;
        if(life.state==='starting'&&!ready)return;
        if(life.state!=='running')return fail('Playit не подключился. Проверь агента и лимиты аккаунта.');
        s.cleanup();
        const tunnels=life.data.tunnels;
        const t=tunnels[0];
        if(tunnels.length!==1||t.id!==id||t.is_disabled||t.destination!=='127.0.0.1:'+PORT||
          !/^[a-z0-9.-]+(:[0-9]{1,5})?$/i.test(t.display_address))return fail('Неверный адрес назначения Playit. Проверь настройки туннеля.');
        ready=true;
        state={phase:'online',address:t.display_address};
      }catch{fail('Не удалось прочитать состояние Playit.');}
    });
  }
  function start(){
    if(active && state.phase!=='setup')return status();
    if(!status().supported || !encrypted())throw Error('Нужны Windows x64 и защищённое хранилище.');
    if(server.state()!=='running')throw Error('Сначала запусти сервер.');
    stop();
    state={phase:'checking'};
    const s=active={cancel:new AbortController()};
    run(s).catch(e=>{if(active===s)stop(e.code==='EADDRINUSE'?'Локальный порт 25576 занят.':e.message||'Ошибка подключения Playit');});
    return status();
  }
  return {status,start,stop,open:()=>{if(active?.link && ['claim','setup'].includes(state.phase))return shell.openExternal(active.link);},
    forget:()=>{stop();store.setSecret(KEY,null);},
    decide:(id,allow)=>active?.gate?.decide(id,allow)??false};
}
module.exports={create,route,binary};
