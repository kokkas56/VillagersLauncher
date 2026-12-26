import React,{useEffect,useState} from 'react';
import {call,on,fmtBytes,fmtDate} from '../lib/api.js';
import {useApp} from '../lib/app.jsx';
import {Section,Empty} from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import Resolve from './Resolve.jsx';
import './team.css';

const api=(name,data)=>call('team:'+name,data);
const flip=(list,item)=>list.includes(item)?list.filter(x=>x!==item):[...list,item];
function FileList({files,selected,pick}){
  return <div className="team-files">{files.map(f=><label key={f.path}>
    {pick&&<input type="checkbox" checked={selected.includes(f.path)} onChange={()=>pick(f.path)}/>}
    <b className={!f.sha?'tm-delete':'tm-add'}>{!f.sha?'−':!f.old?'+':'~'}</b>
    <span>{f.path}</span><small>{fmtBytes(f.size)}</small>
  </label>)}</div>;
}

export default function Team({go,onCount}){
  const {toast,settings,refreshPack,progress}=useApp();
  const [pending,resolve]=useState(null);
  const [device,setDevice]=useState(null),[account,setAccount]=useState('');
  useEffect(()=>on('team-login',setDevice),[]);
  const [user,setUser]=useState(null),[busy,setBusy]=useState(''),[error,fail]=useState('');
  const [tab,setTab]=useState('inbox'),[members,setMembers]=useState([]),[code,setCode]=useState('');
  const [login,setLogin]=useState(''),[name,setName]=useState(''),[issued,setIssued]=useState('');
  const [rename,setRename]=useState(null);
  const [files,setFiles]=useState(null),[picked,pick]=useState([]),[title,setTitle]=useState(''),[note,setNote]=useState('');
  const [team,setTeam]=useState(false),[ids,choose]=useState([]),[review,setReview]=useState(null),[history,setHistory]=useState(false);
  async function run(label,fn){
    if(busy)return;
    setBusy(label);fail('');
    try{await fn();}catch(e){fail(e.message);toast(e.message,'error');}
    finally{setBusy('');}
  }
  async function load(){
    let u;
    try{u=await api('list');}catch(e){setUser(null);setMembers([]);setIssued('');setTab('inbox');onCount(0);throw e;}
    setUser(u);
    if(u?.warning)fail(u.warning);
    onCount(u?.rows.filter(x=>!x.status).length||0);
    choose(prev=>prev.filter(id=>u?.rows.some(r=>r.hash===id)));
  }
  useEffect(()=>{run('Проверяю доступ',load);},[]);
  const refreshMembers=async()=>setMembers(await api('members'));
  const copy=text=>run('Копирую',async()=>{await api('copy',text);toast('Скопировано','ok');});
  const refresh=()=>run('Проверяю GitHub',async()=>{await load();if(tab==='people')await refreshMembers();});
  const tabs=[['inbox','Предложения'],['work','Моя копия'],...(user?.owner?[['people','Участники']]:[])];
  const rows=user?.rows.filter(r=>!!r.status===history)||[];
  const select=next=>{choose(next);setReview(null);};
  function sync(play,choices={}){
    run('Проверяю обновление рабочей копии',async()=>{
      const res=await api('sync',choices);
      if(res.conflicts){resolve({mode:'sync',conflicts:res.conflicts,play});return;}
      resolve(null);
      if(res.version){setFiles(null);await load();toast('Рабочая копия обновлена до #'+res.version,'ok');}
      else if(!play)toast('Установлена актуальная версия','ok');
      if(play)await api('play');
    });
  }
  function inspect(mode,choices=mode==='test'?{}:review?.choices||{},selection=ids,copyPrompt=false){
    run(mode==='review'?'Готовлю сравнение':'Проверяю конфликты',async()=>{
      const res=await api('inspect',{mode,ids:selection,choices});
      if(res.conflicts){setReview(null);resolve({mode:mode==='merge'?'review':mode,conflicts:res.conflicts});return;}
      resolve(null);
      if(mode==='review'){
        setReview({...res,choices});
        if(copyPrompt){await api('copy',res.mergePrompt);toast('Скопирован запрос на проверку и объединение. Вставь его в Codex','ok');}
        return;
      }
      toast((mode==='merge'?'Перенесено в папку автора':'Применено в тестовой копии')+' · '+res.count,'ok');
      setFiles(null);select([]);await load();
      if(mode==='test')setTab('work');
    });
  }
  const access=<div className="tm-actions">
    <button className={'btn '+(account?'ghost':'primary')} onClick={()=>run('Подтверди вход в браузере',async()=>{setAccount(await api('login'));await load();})}>{account?'Сменить аккаунт':'Войти в GitHub'}</button>
    {account&&<b className="tm-add">Подключён @{account}</b>}
  </div>;
  return <div className="page team">
    <div className="page-head"><h2><Icon name="layers" size={22}/> Команда</h2><span className="muted">NotYourSpace</span><div className="grow"/>
      {user&&<span className="muted">{user.name} · @{user.login}</span>}
      <button className="btn ghost" onClick={refresh} disabled={!!busy||!!pending}><Icon name="refresh"/> Обновить</button>
    </div>
    {busy&&<div className="tm-status" role="status">{busy}… {progress?.text}</div>}
    {device&&<div className="tm-status">
      Вставь одноразовый код <b style={{userSelect:'text'}}>{device}</b> на странице GitHub. После подтверждения вернись в лаунчер.
      <div className="tm-actions">
        <button className="btn sm" onClick={()=>api('copy',device)}>Скопировать код GitHub</button>
        <button className="btn sm" onClick={()=>call('shell:open','https://github.com/login/device')}>Открыть GitHub</button>
      </div>
    </div>}
    {error&&<p className="tm-error" role="alert">{error}</p>}
    <fieldset disabled={!!busy}>
    {pending?<Resolve key={pending.conflicts.map(c=>c.id).join()} pending={pending} cancel={()=>resolve(null)}
      apply={choices=>pending.mode==='sync'?sync(pending.play,choices):inspect(pending.mode,choices)}/>:
    !user?<Section title={settings.authorMode?'Вход автора':'Подключение к команде'} icon="friends">
      <p>Подтверди вход в GitHub в браузере. Одноразовый код для сайта скопируется автоматически.</p>
      {access}
      {!settings.authorMode&&<>
        <p>После входа вставь сюда личный код NYD от Кокка из Telegram.</p>
        <div className="tm-actions">
          <input className="input" type="password" autoComplete="off" placeholder="NYD-…" aria-label="Код разработчика" value={code} onChange={e=>setCode(e.target.value)}/>
          <button disabled={!code.trim()} className="btn primary" onClick={()=>run('Принимаю приглашения',async()=>{await api('join',code);setCode('');setTab('work');await load();refreshPack();})}>Присоединиться</button>
          <button className="btn ghost" onClick={()=>run('Отключаю код',async()=>{await api('leave');setCode('');})}>Забыть код</button>
        </div>
      </>}
    </Section>:<>
      <div className="tm-actions tm-tabs">{tabs.map(([id,text])=><button key={id} className={'btn '+(id===tab?'primary':'ghost')} onClick={()=>{setTab(id);if(id==='people')run('Загружаю участников',refreshMembers);}}>{text}</button>)}
        <div className="grow"/>
        {!user.owner&&<button className="btn ghost" onClick={()=>run('Отключаю код',async()=>{await api('leave');setUser(null);onCount(0);})}>Забыть код</button>}
      </div>
      {tab==='people'&&<>
        <Section title="Выдать личный код" icon="user">
          <p>Укажи имя и логин GitHub. Лаунчер создаст личную ветку в закрытом репозитории и пригласит помощника в общий проект. Код даёт текущую сборку и обновления до отзыва. Передай его лично в Telegram.</p>
          <div className="tm-actions">
            <input className="input" aria-label="Имя" placeholder="Имя в команде" maxLength={40} value={name} onChange={e=>setName(e.target.value)}/>
            <input className="input" aria-label="GitHub" placeholder="Логин GitHub" maxLength={40} value={login} onChange={e=>setLogin(e.target.value)}/>
            <button className="btn primary" disabled={!name.trim()||!login.trim()} onClick={()=>run('Создаю доступ',async()=>{
              setIssued('');
              const result=await api('issue',{name,login:login.trim().replace(/^@/,'')});
              setIssued(result);setLogin('');setName('');await refreshMembers();
            })}>Выдать код</button>
          </div>
          {issued&&<div className="tm-actions tm-status"><b>Код выдан. Передай его лично.</b><button className="btn sm" onClick={()=>copy(issued)}>Скопировать код</button></div>}
        </Section>
        <Section title={'Участники · '+members.filter(m=>m.active).length} icon="friends">
          <p>Время последнего подключения обновляется примерно раз в час. Это активность аккаунта, а не статус онлайн.</p>
          {members.some(m=>m.active)&&<button className="btn sm" onClick={()=>run('Открываю последний выпуск команде',async()=>{await api('distribute');await refreshMembers();toast('Доступ обновлён','ok');})}>Повторить отправку последнего выпуска</button>}
          {!members.length&&<Empty>Пока нет участников</Empty>}
          {members.map(m=><div key={m.id} className="tm-row">
            <div className="grow"><b>{m.name}</b> · @{m.by||m.login}
              <small>{!m.active?'Код отключён':m.used?'Подключение · '+fmtDate(m.used):m.unknown?'Нет данных':'Ожидает активации'}{m.active&&m.v?' · Доступна #'+m.v:''}</small>
              <button className="link-btn" onClick={()=>call('shell:open','https://github.com/'+m.repo)}>{m.repo}</button>
              {m.active&&m.branch&&<button className="link-btn" onClick={()=>call('shell:open','https://github.com/'+m.repo+'/tree/'+m.branch)}>Ветка {m.branch}</button>}
            </div>
            {m.code&&<button className="btn sm" onClick={()=>copy(m.code)}>Копировать код</button>}
            <button className="btn sm" onClick={()=>{setLogin(m.login);setName(m.name);setIssued('');}}>Перевыдать</button>
            {rename?.id===m.id?<><input className="input sm" aria-label="Новое имя" maxLength={40} value={rename.name} onChange={e=>setRename({...rename,name:e.target.value})}/>
              <button className="btn sm primary" disabled={!rename.name.trim()} onClick={()=>run('Сохраняю имя',async()=>{await api('edit',rename);setRename(null);await refreshMembers();})}>Сохранить</button>
              <button className="btn sm ghost" onClick={()=>setRename(null)}>Отмена</button></>:
              <button className="btn sm" onClick={()=>setRename({id:m.id,name:m.name})}>Переименовать</button>}
            <button className="btn sm danger" onClick={()=>run('Отзываю доступ',async()=>{await api('edit',{id:m.id,revoke:true});setIssued('');await refreshMembers();})}>{m.active?'Отозвать':'Повторить отзыв'}</button>
          </div>)}
        </Section>
      </>}
      {tab==='work'&&<>
        <Section title={user.trial?'Активен тест №5 · только новые миры':'Тест №5 · Артур и Феникс'} icon="layers">
          <p>Отдельная папка для команды. Punchy сохранён. Убраны Diagonal Walls и Fences, Steam ’n’ Rails, Arts &amp; Crafts и Compat. Не открывай здесь старые миры — пропадут блоки.</p>
          <button className="btn primary" onClick={()=>run('Переключаю копию',async()=>{
            await api('trial',!user.trial);setFiles(null);pick([]);select([]);await load();
          })}>{user.trial?'Вернуться к основной копии':'Перейти к тесту №5'}</button>
        </Section>
        <Section title="Рабочая копия" icon="layers">
          {!user.trial&&<p>{user.owner?'Копия создаётся из папки автора.':'Перед тестом лаунчер загрузит обновления. Если тот же файл изменён у тебя и у автора, выбери итог вручную.'} Кнопка «Заново» сохранит старую копию рядом.</p>}
          {!user.owner&&!user.trial&&<p>Доступна #{user.latest}{user.exists?' · В работе #'+user.version:''} · Для хранения оригинала и копии нужно место на диске.</p>}
          <small className="tm-path">{user.work}</small>
          <div className="tm-actions">
            {!user.trial&&<button className={'btn '+(user.exists?'ghost':'primary')} onClick={()=>run('Копирую сборку',async()=>{await api('create');setFiles(null);await load();})}>{user.exists?'Заново':'Создать копию'}</button>}
            {user.exists&&<>
              <button className="btn" onClick={()=>run('Открываю',()=>api('open'))}>Открыть папку</button>
              {!user.owner&&!user.trial&&<button className="btn" onClick={()=>sync(false)}>Обновить копию</button>}
              <button className="btn" onClick={()=>user.owner?run('Запускаю',()=>api('play')):sync(true)}><Icon name="play"/> Тестировать</button>
              <button className="btn primary" onClick={()=>run('Сравниваю файлы',async()=>{setFiles(await api('scan'));pick([]);})}>Проверить изменения</button>
            </>}
          </div>
        </Section>
        {files&&<Section title={'Изменения · '+files.length} icon="pencil">
          {!files.length?<Empty>Новых изменений нет</Empty>:<>
            <div className="tm-actions"><button className="link-btn" onClick={()=>pick(picked.length===files.length?[]:files.map(f=>f.path))}>{picked.length===files.length?'Снять выбор':'Выбрать всё'}</button><span>Выбрано {picked.length}</span></div>
            <FileList files={files} selected={picked} pick={key=>pick(flip(picked,key))}/>
            <input className="input" value={title} maxLength={90} onChange={e=>setTitle(e.target.value)} placeholder="Коротко о правке · можно оставить пустым"/>
            <textarea className="input" rows={2} maxLength={260} value={note} onChange={e=>setNote(e.target.value)} placeholder="Что поменялось и как это проверить"/>
            <div className="tm-actions">
              {!user.owner&&<select className="input" value={team?'all':'owner'} onChange={e=>setTeam(e.target.value==='all')}><option value="owner">Только Кокку</option><option value="all">Всей команде</option></select>}
              <button className="btn primary" disabled={!picked.length} onClick={()=>run('Отправляю предложение',async()=>{
                const first=picked[0].split('/').pop().slice(0,68);
                const auto=first+(picked.length>1?' и ещё '+(picked.length-1):'');
                await api('send',{title:title.trim()||auto,note,files:files.filter(f=>picked.includes(f.path)),team});
                setFiles(null);setTitle('');setNote('');setTeam(false);setTab('inbox');await load();toast('Отправлено','ok');
              })}>{team||user.owner?'Отправить команде':'Отправить Кокку'}</button>
            </div>
          </>}
        </Section>}
      </>}
      {tab==='inbox'&&<>
        <Section title={history?'Обработанные на этом компьютере':'Новые предложения'} icon="bell" right={<button className="link-btn" onClick={()=>{setHistory(!history);select([]);}}>{history?'К новым':'Архив'}</button>}>
          <p>Выбери одно или несколько обновлений. Перед запуском чужих модов и скриптов проверь их содержимое. Тестовая копия отделяет файлы игры, но не изолирует программы от компьютера.</p>
          {!rows.length&&<Empty>{history?'Архив пуст':'Предложений пока нет'}</Empty>}
          {rows.map(r=><label className="tm-row tm-choice" key={r.hash}>
            <input type="checkbox" checked={ids.includes(r.hash)} onChange={()=>select(flip(ids,r.hash))}/>
            <div className="grow"><b>{r.title}</b><small>@{r.by} · {r.repo.endsWith('-team')?'Вся команда':'Лично автору'} · {fmtDate(r.date)} {r.status==='merged'?'· Объединено':''}</small><div className="tm-note">{r.summary}</div></div>
            <small>{fmtBytes(r.size)}</small>
          </label>)}
          {!!rows.length&&<div className="tm-actions">
            {user.owner&&!history&&<button className="btn" onClick={()=>{
              const incoming=rows.filter(r=>r.by!==user.login).map(r=>r.hash);
              if(!incoming.length){toast('Новых правок от помощников пока нет','info');return;}
              select(incoming);inspect('review',{},incoming,true);
            }}>Все правки → запрос на объединение</button>}
            <button className="btn" disabled={!ids.length} onClick={()=>inspect('test')}>В тестовую копию</button>
            {user.owner&&<button className="btn primary" disabled={!ids.length} onClick={()=>inspect('review')}>{review?'Обновить проверку':'Подготовить для Codex'}</button>}
            {!history&&<button className="btn ghost" disabled={!ids.length} onClick={()=>run('В архив',async()=>{await api('archive',ids);select([]);await load();})}>В архив</button>}
          </div>}
        </Section>
        {review&&<Section title={'Проверка · '+review.files.length+' файлов'} icon="layers">
          <FileList files={review.files}/>
          <p>{review.summary||'Вставь запрос в чат Codex на этом компьютере. После объединения в чате отправь предложения в архив. Если выбрал только проверку, нажми «Обновить проверку» для той же выборки.'}</p>
          <div className="tm-actions">
            <button className="btn" onClick={()=>copy(review.prompt)}>Только проверка</button>
            <button className="btn" onClick={()=>copy(review.mergePrompt)}>Скопировать запрос на объединение</button>
            <button className="btn primary" disabled={!review.approved} onClick={()=>inspect('merge')}>Объединить у себя</button>
          </div>
        </Section>}
        {user.owner&&<div className="tm-actions"><button className="btn ghost" onClick={()=>run('Открываю',()=>api('open','backups'))}>Резервные копии</button><div className="grow"/><button className="btn" onClick={()=>go('author')}>К выпуску для игроков →</button></div>}
      </>}
    </>}
    </fieldset>
  </div>;
}
