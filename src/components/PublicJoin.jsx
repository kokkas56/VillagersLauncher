import React, { useEffect, useState } from 'react';
import { call, on } from '../lib/api.js';

export function JoinRequest() {
  const [request,set]=useState(null);
  const [now,tick]=useState(Date.now);
  useEffect(()=>on('public-request',r=>{tick(Date.now());set(r);}),[]);
  useEffect(()=>{
    if(!request)return;
    const timer=setInterval(()=>tick(Date.now()),250);
    return ()=>clearInterval(timer);
  },[request]);
  if(!request||request.expires<=now)return null;
  const decide=ok=>{set(null);call('hosting:publicDecide',request.id,ok).catch(()=>{});};
  return <section role="alertdialog" aria-label="Запрос на вход" style={{position:'fixed',bottom:24,right:24,zIndex:99999,maxWidth:355,background:'#0a192d',border:'1px solid #5997a4',boxShadow:'0 8px 40px #0009',borderRadius:16,padding:18,WebkitAppRegion:'no-drag'}}>
    <b>{request.name} хочет войти на сервер</b>
    <p className="small">Ник не проверен. Разрешай вход, только если ждёшь друга. Через {Math.ceil((request.expires-now)/1000)} с запрос закроется.</p>
    <div className="row"><button className="btn sm" onClick={()=>decide(false)}>Отклонить</button>
    <button className="btn sm primary" onClick={()=>decide(true)}>Впустить один раз</button></div>
  </section>;
}

export default function PublicJoin({running,toast}) {
  const [st,set]=useState(null);
  const [importing,showImport]=useState(false);
  const [boot,setBoot]=useState(true);
  const agentInput=React.useRef(null);
  const [draft,edit]=useState(null);
  const [manualAuto,setManualAuto]=useState(null);
  const [auto,choose]=useState(false);
  const [confirm,ask]=useState(false);
  useEffect(()=>{
    let live=true;
    const refresh=()=>call('hosting:publicStatus').then(x=>{if(live)set(x);}).catch(()=>{});
    refresh();
    const id=setInterval(refresh,2000);
    return ()=>{live=false;clearInterval(id);};
  },[running]);
  if(!st?.supported)return null;
  const {phase,address}=st;
  const act=async (action,value)=>{
    try{ask(false);await call('hosting:public'+action,value);set(await call('hosting:publicStatus'));if(action==='Address'){edit(null);if(!running)toast('Адрес сохранён. Запусти сервер для проверки.','ok');}if(action==='Remember'||action==='Stop')setManualAuto(null);}
    catch(e){toast(e.message,'error');}
  };
  const addressText=draft??st.saved;
  const manualRemember=manualAuto??(st.auto&&st.autoAddress===addressText);
  const paste=async()=>{
    try{edit((await navigator.clipboard.readText()).trim());}
    catch{toast('Вставь адрес в поле через Ctrl+V','error');}
  };
  const bind=async file=>{
    const secret=file?'':agentInput.current?.value;
    if(agentInput.current)agentInput.current.value='';
    try{
      const result=await call('hosting:publicImport',{file,secret,address:addressText.trim(),auto:boot});
      if(!result)return;
      set(result);showImport(false);
      toast('Агент проверен и привязан к этой сборке','ok');
    }catch(error){toast(error.message,'error');}
  };
  const idle=phase==='off'||phase==='error';
  return <div className="srv-key">
    <b className="small">Другие лаунчеры · Minecraft Java</b>
    <small className="muted">Друг вводит адрес в «Сетевой игре». Каждое подключение по этому адресу подтверждаешь ты. Пароль от ключа здесь не действует. Нужна совместимая сборка.</small>
    {st.error&&<small role="alert">{st.error}</small>}
    {(idle||phase==='legacy'||phase==='setup')&&!st.linked&&!confirm&&<>
      <button className="btn sm" onClick={()=>showImport(!importing)}>{importing?'Назад':'Привязать существующего агента'}</button>
      {importing&&<>
        <small>Останови другие копии этого агента. В Playit оставь у него один туннель Minecraft Java на 127.0.0.1:25576 без Proxy Protocol. Лаунчер сам запустит агент и остановит его вместе с сервером.</small>
        <input className="input mono" aria-label="Public Address для проверки" value={addressText} onChange={e=>edit(e.target.value)} placeholder="Public Address для сверки (необязательно)" maxLength={260}/>
        <input type="password" ref={agentInput} className="input mono" aria-label="Секретный ключ агента Playit" placeholder="Secret Key агента Playit" autoComplete="new-password" spellCheck={false} maxLength={1024}/>
        <small className="muted">Вставь ключ агента или выбери его playit.toml. Ключ хранится в защищённом хранилище Windows. Не отправляй его друзьям. Публичный адрес сам по себе не даёт прав на запуск.</small>
        <label className="check-row"><input type="checkbox" checked={boot} onChange={e=>setBoot(e.target.checked)}/> Запускать вместе с этим сервером</label>
        <div className="row" style={{flexWrap:'wrap'}}>
          <button className="btn sm primary" onClick={()=>bind(false)}>Привязать по ключу</button>
          <button className="btn sm" onClick={()=>bind(true)}>Выбрать playit.toml</button>
          <button className="btn sm ghost" onClick={()=>act('Agents')}>Мои агенты</button>
        </div>
        {running&&<small>Сервер уже работает. После проверки адрес откроется сразу, каждый вход нужно подтвердить.</small>}
      </>}
    </>}
    {idle&&st.linked&&<>
      <small>Привязан агент Playit</small>
      <code className="mono key-text">{st.linked}</code>
      <label className="check-row"><input type="checkbox" checked={st.auto} onChange={e=>act('Remember',e.target.checked)}/> Запускать вместе с этим сервером</label>
      <div className="row">
        <button className="btn sm primary" disabled={!running} onClick={()=>act('Launch')}>{running?'Запустить агента':'Сначала запусти сервер'}</button>
        <button className="btn sm ghost" onClick={()=>{if(window.confirm('Забыть привязку на этом ПК? Туннель и агент останутся в Playit.'))act('Unlink');}}>Отвязать</button>
      </div>
    </>}
    {(phase==='online'||(idle&&!st.linked&&!importing&&st.auto&&!confirm))&&<label className="check-row">
      <input type="checkbox" checked={st.auto} onChange={e=>act('Remember',e.target.checked)}/> Открывать адрес при запуске этого сервера
    </label>}
    {(idle||phase==='setup'||phase==='legacy')&&!confirm&&!st.linked&&!importing&&<>
      <label className="small" htmlFor="playit-existing">Готовый адрес Playit</label>
      <div className="row">
        <input id="playit-existing" className="input mono" style={{minWidth:0,flex:1}} placeholder="example.tun.ply.gg" autoComplete="off" maxLength={260}
          value={addressText} onChange={e=>edit(e.target.value)}/>
        <button className="btn sm" onClick={paste}>Вставить</button>
      </div>
      <small className="muted">Скопируй Public Address в Playit. На этом ПК должен работать агент туннеля. В Origin Configuration укажи 127.0.0.1:{st.port} без Proxy Protocol. Порт самой игры обходит подтверждение.</small>
      {running&&<label className="check-row"><input type="checkbox" checked={!!manualRemember} onChange={e=>setManualAuto(e.target.checked)}/> Открывать этот адрес при запуске сервера</label>}
      <button className="btn sm primary" disabled={!addressText.trim()} onClick={()=>act('Address',{address:addressText,auto:!!manualRemember})}>{running?'Проверить и открыть':'Сохранить адрес'}</button>
      {idle&&<small className="muted">Нет готового адреса? Лаунчер может создать туннель сам.</small>}
    </>}
    {idle && !confirm && !st.linked && !importing && <div className="row">
      <button className="btn sm" disabled={!running} onClick={()=>{choose(st.auto);ask(true);}}>{!running?'Сначала запусти сервер':st.paired?'Использовать встроенный агент':'Войти в Playit'}</button>
      {st.paired&&<button className="btn ghost sm" onClick={()=>{if(window.confirm('Забыть привязку на этом ПК? Удали старого агента в Playit, чтобы освободить место.'))act('Forget');}}>Забыть привязку</button>}
    </div>}
    {idle && confirm && <><small>SpaceLauncher загрузит официальный агент Playit, найдёт или создаст бесплатный адрес Minecraft Java и откроет доступ через интернет. Ник можно подменить. Вход операторов по адресу заблокирован. Не меняй настройки агента при активном доступе.</small>
      <label className="check-row"><input type="checkbox" checked={auto} onChange={e=>choose(e.target.checked)}/> Открывать адрес при запуске этого сервера</label>
      <div className="row"><button className="btn sm primary" disabled={!running} onClick={()=>act('Start',auto)}>Продолжить</button><button className="btn sm ghost" onClick={()=>ask(false)}>Отмена</button></div></>}
    {phase==='claim'&&<><small>Один раз подтверди привязку в браузере. Адрес появится здесь автоматически. Ссылку привязки никому не отправляй.</small><button className="btn sm" onClick={()=>act('Open')}>Открыть Playit</button></>}
    {!importing&&phase==='legacy'&&<><small>У прежнего агента нет туннеля и права создать его. Подтверди новую привязку в Playit. Старого агента лаунчер не удалит.</small>
      <button className="btn sm primary" onClick={()=>act('Relink',auto)}>Привязать заново</button></>}
    {!importing&&phase==='setup'&&<><small>{st.problem} Настройки не изменены. Не направляй его на порт самой игры.</small>
      <div className="row"><button className="btn sm" onClick={()=>act('Open')}>Открыть Playit</button><button className="btn sm primary" onClick={()=>act('Start',auto)}>Проверить и открыть</button></div></>}
    {phase==='creating'&&<small>Получаем адрес Minecraft Java в Playit…</small>}
    {['download','checking','connecting'].includes(phase)&&<small>{phase==='download'?'Подготовка агента Playit…':'Проверяем подключение…'}</small>}
    {phase==='online'&&st.external&&<small>Адрес проверен. Кнопка закрывает вход через лаунчер. Сам внешний туннель остаётся в Playit.</small>}
    {phase==='online'&&<><div className="row"><code className="mono key-text" style={{userSelect:'text'}}>{address}</code>
      <button className="btn sm primary" onClick={async()=>{try{await navigator.clipboard.writeText(address);toast('Адрес скопирован','ok');}catch{toast('Выдели адрес и скопируй вручную','error');}}}>Скопировать адрес</button></div>
      <small>При входе у тебя будет 20 секунд на ответ. Закрытие доступа отключит игроков, вошедших через Playit.</small></>}
    {!idle&&<button className="btn sm ghost" onClick={()=>act('Stop')}>{phase==='online'?(st.auto?'Закрыть до перезапуска сервера':'Закрыть доступ по адресу'):'Отменить'}</button>}
  </div>;
}
