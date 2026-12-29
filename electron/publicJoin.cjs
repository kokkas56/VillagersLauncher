const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const {setTimeout:wait}=require('node:timers/promises');
const {gate}=require('./joinGate.cjs');
const {normalize,checkAddress}=require('./existingTunnel.cjs');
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
  let r;
  try{
    r=await fetch('https://api.playit.gg/'+route,{method:'POST',redirect:'error',headers,body:JSON.stringify(body),signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])});
  }catch(e){
    signal.throwIfAborted();
    throw Error(e.name==='TimeoutError'?'Playit не ответил за 12 секунд. Проверь соединение и VPN.':'Нет соединения с API Playit. Проверь сеть и VPN.');
  }
  return parseReply(r,route);
}
async function parseReply(r,route){
  if(r.status===429)throw Error('Playit ограничил частоту запросов. Подожди минуту перед повтором.');
  const reply=await r.json().catch(()=>null);
  if(!r.ok||reply?.status!=='success'){
    const raw=reply?.data?.message??reply?.data;
    const reason=typeof raw==='string'?raw:'';
    const stage=route==='v1/tunnels/create'?'создание туннеля':route==='v1/agents/rundata'?'проверка агента':'привязка';
    const message={
      RequiresVerifiedAccount:'Подтверди почту в Playit и повтори подключение.',
      EmailMustBeVerified:'Подтверди почту в Playit и повтори подключение.',
      GuestAccountNotAllowed:'Войди в подтверждённый аккаунт Playit.',
      AgentNotSelfManaged:'Для автоматического создания нужна новая привязка Playit.',
      InvalidAgentKey:'Привязка устарела. Забудь её и войди в Playit заново.',
      RequiresPlayitPremium:'Playit отказал в бесплатном туннеле. Проверь лимиты аккаунта.',
      AgentVersionTooOld:'Playit ещё не зарегистрировал версию агента. Повтори подключение.',
    };
    const fallback=r.status>=500?'Сбой сервиса Playit. Повтори позже.':'Playit отклонил запрос. Проверь привязку и лимиты аккаунта.';
    const error=Error((Object.hasOwn(message,reason)?message[reason]:fallback)+' ('+stage+', HTTP '+r.status+')');
    error.reason=reason;
    throw error;
  }
  return reply.data;
}
function routeProblem(data){
  if((data.tunnels?.length||0)+(data.pending?.length||0)>1)return 'У агента несколько туннелей. Нужен отдельный агент с одним туннелем.';
  if(data.pending?.length)return 'Playit ещё настраивает туннель. Проверь тип и дождись активации.';
  const t=data.tunnels?.[0];
  if(!t?.id)return 'Playit пока не выдал туннель.';
  if(t.disabled_reason)return 'Туннель отключён в Playit. Проверь его состояние в аккаунте.';
  if(t.port_count!==1 || t.port_type!=='tcp' || t.tunnel_type!=='minecraft-java')
    return 'Выбран другой тип туннеля. Нужен Minecraft Java с одним TCP-портом.';
  const fields=t.agent_config?.fields||[];
  const field=name=>fields.find(f=>f.name===name)?.value;
  if(!['127.0.0.1','',undefined].includes(field('local_ip')))return 'В Playit указан другой Local IP. Нужен 127.0.0.1.';
  if(field('local_port')!==String(PORT))return 'В Playit неверный Local Port. Укажи '+PORT+'.';
  if(![undefined,'','none','off','false','disabled'].includes(field('proxy_protocol')))return 'Отключи Proxy Protocol в Playit.';
  return null;
}
function route(data){
  return routeProblem(data)?null:data.tunnels[0].id;
}
// Playit v1. The default allocation uses the Minecraft Java preset, never a paid region.
function tunnelRequest(agent_id){
  return {
    ports:{type:'tunnel-type',details:'minecraft-java'},
    origin:{type:'agent',data:{agent_id,config:{fields:[
      {name:'local_ip',value:'127.0.0.1'},
      {name:'local_port',value:String(PORT)}
    ]}}},
    name:'SpaceLauncher',enabled:true,alloc:null,firewall_id:null
  };
}
async function provision({signal,secret,agent,store,check,request=api,delay=wait}){
  const key='playit:pending:'+agent;
  const read=async()=>{
    const d=await request('v1/agents/rundata',{},signal,secret);
    check();
    if(d.agent_id!==agent || !Array.isArray(d.tunnels) || !Array.isArray(d.pending))
      throw Error('Playit не подтвердил данные агента.');
    return d;
  };
  let d=await read();
  let expected=store.getSecret(key);
  // Never create a second tunnel when Playit is still assigning an address.
  if(!d.tunnels.length && !d.pending.length && !expected){
    if(!d.permissions?.is_self_managed)throw Error('Нужна новая привязка Playit.');
    check();
    let result;
    try{result=await request('v1/tunnels/create',tunnelRequest(agent),signal,secret);}
    catch(error){
      if(d.permissions?.account_status==='email-not-verified' && !error.message.includes('почту'))
        throw Error(error.message+' В Playit также не подтверждена почта. Подтверди её и повтори вход.');
      throw error;
    }
    if(!result?.id)throw Error('Playit не вернул номер туннеля.');
    expected=result.id;
    store.setSecret(key,expected);
    check();
  }
  for(let i=0;i<24;i++){
    if(d.tunnels.length+d.pending.length>1)throw Error('Для SpaceLauncher нужен отдельный агент с одним туннелем.');
    if(d.tunnels.length){
      const id=route(d);
      if(!id || (expected && id!==expected))throw Error('Playit вернул другой туннель. Доступ закрыт.');
      if(expected)store.setSecret(key,null);
      return id;
    }
    await delay(1500,null,{signal});
    d=await read();
  }
  throw Error('Playit ещё не выдал адрес. Проверь состояние агента и повтори подключение.');
}
function agentInfo(data,address){
  if(!data?.agent_id||!Array.isArray(data.tunnels)||!Array.isArray(data.pending))throw Error('Playit не подтвердил агента.');
  const issue=routeProblem(data);
  if(issue)throw Error(issue+' Проверь Origin Configuration. Для входа нужен 127.0.0.1:25576.');
  const [t]=data.tunnels;
  if(typeof t.display_address!=='string'||!/^[a-z0-9.-]+(:[0-9]{1,5})?$/i.test(t.display_address))
    throw Error('У агента пока нет публичного адреса.');
  const host=t.display_address.toLowerCase();
  if(address && host!==address.trim().toLowerCase())throw Error('Адрес туннеля не совпал. Проверь ключ и Public Address в Playit.');
  return {agent:data.agent_id,id:t.id,host,imported:true};
}
function create({store,server,shell,notify,encrypted,request=api}){
  let active=null, state={phase:'off'};
  const autoKey=()=> 'playit:auto:'+digest(JSON.stringify([store.get().profileId,server.dir()]));
  const auto=()=>store.getSecret(autoKey());
  const manualKey=()=>autoKey()+':address';
  const bindingKey=()=>autoKey()+':existing';
  const binding=()=>store.getSecret(bindingKey());
  const status=()=>({...state,linked:binding()?.host||null,autoAddress:auto()?.address||null,saved:store.getSecret(manualKey())||'',auto:!!auto(),port:PORT,paired:!!store.getSecret(KEY),supported:process.platform==='win32'&&process.arch==='x64'});
  function stop(error){
    const s=active; active=null;
    state=error?{phase:'error',error}:{phase:'off'};
    if(!s)return;
    s.cancel.abort(); clearInterval(s.poll);
    s.child?.stdin.end();
    if(s.child && s.child.exitCode===null)s.child.kill();
    s.gate?.close(); s.cleanup?.(); notify(null);
  }
  async function listen(s,check){
    const base=server.dir();
    const props=fs.readFileSync(path.join(base,'server.properties'),'utf8');
    const target=Number(/^server-port=(\d+)\s*$/m.exec(props)?.[1]);
    if(!Number.isInteger(target)||target<1||target>65535||target===PORT)throw Error('Проверь порт сервера. Для входа зарезервирован 25576.');
    s.gate=gate({port:PORT,target,notify,versionName:()=>s.marker||'SpaceLauncher',blocked:({name,uuid})=>{
      try{
        const file=path.join(base,'ops.json');
        const ops=JSON.parse(fs.readFileSync(file,'utf8'));
        return (s.address && state.phase!=='online')||server.state()!=='running'||ops.some(op=>op.name.toLowerCase()===name.toLowerCase()||op.uuid.replaceAll('-','').toLowerCase()===uuid);
      }catch{return true;}
    }});
    await s.gate.listen(); check();
  }
  async function external(s){
    const signal=s.cancel.signal;
    const check=()=>{signal.throwIfAborted();if(server.state()!=='running')throw Error('Сервер остановлен.');};
    s.marker=crypto.randomUUID();
    await listen(s,check);
    await checkAddress(s.address,s.marker,signal,require('./extras.cjs').pingServer);
    check();
    s.marker=null;
    store.setSecret(autoKey(),s.remember?{address:s.address}:null);
    state={phase:'online',external:true,address:s.address};
  }
  async function run(s){
    if(s.address)return external(s);
    const {signal}=s.cancel;
    const check=()=>{signal.throwIfAborted();if(server.state()!=='running')throw Error('Сервер остановлен.');};
    const dir=path.join(store.RUNTIME_DIR,'playit');
    let secret=s.expected?.imported?binding()?.secret:s.relink?null:store.getSecret(KEY);
    if(s.expected&&!secret)throw Error('Сначала привяжи Playit.');
    if(!secret){
      state={phase:'claim'};
      const code=crypto.randomBytes(5).toString('hex');
      s.link='https://playit.gg/claim/'+code;
      const deadline=Date.now()+300000;
      let first=true;
      while(true){
        check();
        const result=await api('claim/setup',{code,agent_type:'self-managed',version:'playit 2.1.1'},signal);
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
    const data=await request('v1/agents/rundata',{},signal,secret);
    check();
    let id=route(data);
    if(!data.agent_id || !Array.isArray(data.tunnels) || !Array.isArray(data.pending))throw Error('Playit не вернул список туннелей.');
    if(s.expected?.imported)agentInfo(data,s.expected.host);
    if(s.expected && (s.expected.agent!==data.agent_id || s.expected.id!==id))
      throw Error('Туннель изменился. Для открытия требуется твоё подтверждение.');
    if(!id && (data.tunnels.length || data.pending.length>1 || data.pending.some(p=>p.tunnel_type!=='minecraft-java' || p.port_type!=='tcp' || p.port_count!==1))){
      state={phase:'setup',problem:routeProblem(data)};
      s.link='https://playit.gg/account/tunnels';
      return;
    }
    if(id && store.getSecret('playit:pending:'+data.agent_id)===id)store.setSecret('playit:pending:'+data.agent_id,null);
    if(!id && !data.pending.length && !data.permissions?.is_self_managed){
      state={phase:'legacy'};
      return;
    }
    s.agent=data.agent_id;
    state={phase:'download'};
    const exe=await binary(dir,signal);
    check();
    await listen(s,check);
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
    let seq=0, last=started, ready=false, creating=false;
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
        if(life.state==='disabled_over_limit')return fail('Playit отключил агента из-за лимита. Проверь список Agents. Новый агент не нужен.');
        if(life.state==='has_invalid_secret')return fail('Playit отклонил ключ. Проверь привязку агента.');
        if(life.state!=='running')return fail('Playit не подключился. Проверь агента и лимиты аккаунта.');
        s.cleanup();
        const tunnels=life.data.tunnels;
        if(life.data.agent_id!==s.agent)return fail('Playit сменил агента. Доступ закрыт.');
        if(!id){
          if(tunnels.length>1 || tunnels.some(t=>t.is_disabled||t.destination!=='127.0.0.1:'+PORT))
            return fail('Обнаружено другое назначение Playit. Доступ закрыт.');
          if(!creating){
            creating=true;
            state={phase:'creating'};
            provision({signal,secret,agent:s.agent,store,check}).then(value=>{id=value;}).catch(err=>fail(err.message));
          }
          return;
        }
        // The daemon refreshes its own tunnel list every three seconds.
        if(creating&&!ready&&!tunnels.length)return;
        const t=tunnels[0];
        if(tunnels.length!==1||t.id!==id||t.is_disabled||t.destination!=='127.0.0.1:'+PORT||
          !/^[a-z0-9.-]+(:[0-9]{1,5})?$/i.test(t.display_address))return fail('Неверный адрес назначения Playit. Проверь настройки туннеля.');
        if(s.expected?.imported && t.display_address.toLowerCase()!==s.expected.host)return fail('Адрес агента изменился. Проверь его в Playit.');
        if(!ready){
          s.id=id;
          store.setSecret(autoKey(),s.remember?(s.expected?.imported?s.expected:{agent:s.agent,id}):null);
          ready=true;
        }
        state={phase:'online',address:t.display_address};
      }catch{fail('Не удалось прочитать состояние Playit.');}
    });
  }
  function start(remember=false,relink=false,expected=null,address=null){
    if(active && state.phase!=='setup' && !(relink && state.phase==='legacy'))return status();
    if(!status().supported || !encrypted())throw Error('Нужны Windows x64 и защищённое хранилище.');
    if(server.state()!=='running')throw Error('Сначала запусти сервер.');
    stop();
    state={phase:'checking'};
    const s=active={cancel:new AbortController(),remember:remember===true,relink,expected,address};
    run(s).catch(e=>{if(active===s)stop(e.code==='EADDRINUSE'?'Локальный порт 25576 занят.':e.message||'Ошибка подключения Playit');});
    return status();
  }
  let running=false;
  function serverState(value){
    const was=running;
    running=value==='running';
    if(!running){stop();return;}
    if(was||active)return;
    try{
      const expected=auto();
      if(expected?.address)start(true,false,null,normalize(expected.address));
      else if(expected?.id && expected?.agent)start(true,false,expected);
    }catch(error){stop(error.message);}
  }
  function identity(){
    const b=binding();
    if(!b)throw Error('Сначала привяжи существующего агента.');
    return {agent:b.agent,id:b.id,host:b.host,imported:true};
  }
  function ensureIdle(){
    if(active && !['setup','legacy'].includes(state.phase))throw Error('Сначала закрой текущий доступ.');
  }
  async function importAgent(input){
    ensureIdle();
    if(!encrypted()||!status().supported)throw Error('Нужны Windows x64 и защищённое хранилище.');
    const secret=require('./playitImport.cjs').agentKey(input?.secret);
    const key=bindingKey();
    if(binding())throw Error('Уже есть привязанный агент. Сначала отключи его.');
    if(active)stop();
    const s=active={cancel:new AbortController()};
    state={phase:'checking'};
    try{
      const data=await request('v1/agents/rundata',{},s.cancel.signal,secret);
      s.cancel.signal.throwIfAborted();
      if(key!==bindingKey()||s!==active)throw Error('Профиль изменился.');
      const info=agentInfo(data,input.address);
      store.setSecret(key,{...info,secret});
      store.setSecret(autoKey(),input.auto===true?info:null);
      stop();
      if(server.state()==='running')start(input.auto===true,false,info);
      return status();
    }catch(error){
      if(active===s)stop();
      if(s.cancel.signal.aborted && error.name==='AbortError')return null;
      throw Error(error.message||'Не удалось проверить агента.');
    }
  }
  function forgetAgent(){
    ensureIdle();
    if(auto()?.imported)store.setSecret(autoKey(),null);
    store.setSecret(bindingKey(),null);
    stop();
  }
  function remember(enabled){
    if(binding() && !active){store.setSecret(autoKey(),enabled?identity():null);return;}
    if(active?.expected?.imported && state.phase==='online'){
      store.setSecret(autoKey(),enabled?identity():null);return;
    }
    if(enabled && state.phase!=='online')throw Error('Сначала получи адрес.');
    store.setSecret(autoKey(),enabled?(active.address?{address:active.address}:{agent:active.agent,id:active.id}):null);
  }
  function useAddress(input){
    if(active && !['setup','legacy'].includes(state.phase))throw Error('Сначала закрой текущий доступ.');
    const address=normalize(input?.address);
    if(active)stop();
    store.setSecret(manualKey(),address);
    if(auto()?.address!==address)remember(false);
    if(server.state()==='running')return start(input.auto===true,false,null,address);
    return status();
  }
  return {status,serverState,remember,useAddress,importAgent,forgetAgent,
    startAgent:()=>start(!!auto()?.imported,false,identity()),start:(remember)=>start(remember),
    relink:(remember)=>{if(state.phase==='legacy')return start(remember,true);},
    stop,open:()=>{if(active?.link && ['claim','setup'].includes(state.phase))return shell.openExternal(active.link);},
    forget:()=>{stop();if(!auto()?.address)remember(false);store.setSecret(KEY,null);},
    decide:(id,allow)=>active?.gate?.decide(id,allow)??false};
}
module.exports={create,route,binary,provision,tunnelRequest,parseReply,agentInfo};
