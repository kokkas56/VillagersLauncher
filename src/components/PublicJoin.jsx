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
  const act=async action=>{
    try{ask(false);await call('hosting:public'+action);set(await call('hosting:publicStatus'));}
    catch(e){toast(e.message,'error');}
  };
  const idle=phase==='off'||phase==='error';
  return <div className="srv-key">
    <b className="small">Другие лаунчеры · Minecraft Java</b>
    <small className="muted">Друг вводит адрес в «Сетевой игре». Каждое подключение по этому адресу подтверждаешь ты. Пароль от ключа здесь не действует. Нужна совместимая сборка.</small>
    {st.error&&<small role="alert">{st.error}</small>}
    {idle && !confirm && <div className="row">
      <button className="btn sm" disabled={!running} onClick={()=>ask(true)}>{running?'Получить адрес через Playit':'Сначала запусти сервер'}</button>
      {st.paired&&<button className="btn ghost sm" onClick={()=>{if(window.confirm('Забыть привязку на этом ПК? Удали старого агента в Playit, чтобы освободить место.'))act('Forget');}}>Забыть привязку</button>}
    </div>}
    {idle && confirm && <><small>Playit.gg бесплатно передаёт игровой трафик. Лаунчер скачает агент с GitHub. Адрес станет доступен из интернета, ник можно подменить. Вход операторов по адресу заблокирован. Создай отдельный агент только для этого сервера и не меняй его настройки при активном доступе.</small>
      <div className="row"><button className="btn sm primary" disabled={!running} onClick={()=>act('Start')}>Продолжить</button><button className="btn sm ghost" onClick={()=>ask(false)}>Отмена</button></div></>}
    {phase==='claim'&&<><small>Подтверди привязку нового агента в своём аккаунте Playit. Ссылку привязки никому не отправляй.</small><button className="btn sm" onClick={()=>act('Open')}>Открыть Playit</button></>}
    {phase==='setup'&&<><small>В Playit оставь у этого агента только один туннель Minecraft Java (TCP). Local IP — 127.0.0.1, Local Port — <b>{st.port}</b>. Отключи Proxy Protocol. Не указывай порт самой игры, иначе вход пройдёт без подтверждения.</small>
      <div className="row"><button className="btn sm" onClick={()=>act('Open')}>{st.existing?'Настроить туннель':'Создать туннель'}</button><button className="btn sm primary" onClick={()=>act('Start')}>Проверить и открыть</button></div></>}
    {['download','checking','connecting'].includes(phase)&&<small>{phase==='download'?'Подготовка агента Playit…':'Проверяем подключение…'}</small>}
    {phase==='online'&&<><div className="row"><code className="mono key-text" style={{userSelect:'text'}}>{address}</code>
      <button className="btn sm primary" onClick={async()=>{try{await navigator.clipboard.writeText(address);toast('Адрес скопирован','ok');}catch{toast('Выдели адрес и скопируй вручную','error');}}}>Скопировать адрес</button></div>
      <small>При входе у тебя будет 20 секунд на ответ. Закрытие доступа отключит игроков, вошедших через Playit.</small></>}
    {!idle&&<button className="btn sm ghost" onClick={()=>act('Stop')}>{phase==='online'?'Закрыть доступ по адресу':'Отменить'}</button>}
  </div>;
}
