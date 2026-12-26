import React,{useMemo,useState} from 'react';
import {diffLines} from 'diff';
import {Section} from '../components/ui.jsx';
import {fmtBytes} from '../lib/api.js';

function blocks(current,source,original){
  const parts=diffLines(current,source,{timeout:100,maxEditLength:1000});
  if(!parts)return null;
  let pos=0;
  const rows=[];
  for(const part of parts){
    if(!part.added&&!part.removed){pos+=part.value.length;continue;}
    let row=rows.at(-1);
    if(!row||row.end!==pos){
      row={start:pos,end:pos,old:'',next:''};
      rows.push(row);
    }
    if(part.removed){row.old+=part.value;pos+=part.value.length;row.end=pos;}
    else row.next+=part.value;
  }
  const lines=s=>s.match(/[^\n]*\n|[^\n]+$/g)||[];
  const baseline=lines(original),result=[];
  let offset=0,line=0;
  for(const row of rows){
    line+=lines(current.slice(offset,row.start)).length;
    const before=lines(row.old),after=lines(row.next);
    if(before.length===after.length){
      let start=row.start;
      before.forEach((old,i)=>{
        const next=after[i],end=start+old.length;
        result.push({start,end,old,next,line:line+i+1,restore:baseline[line+i]===next});
        start=end;
      });
    }else result.push({...row,line:line+1});
    offset=row.end;
    line+=before.length;
  }
  return result.sort((a,b)=>Number(!!a.restore)-Number(!!b.restore));
}

function Compare({file,value,set}){
  const {variants,canEdit}=file;
  const [index,show]=useState(1);
  const current=value?.text??variants[value?.index??0].text??'';
  const source=variants[index].text;
  const original=variants[0].text||'';
  const diff=useMemo(()=>canEdit&&source!==null?blocks(current,source,original):null,[current,source,canEdit,original]);
  return <>
    <p>Выбери вариант целиком или собери итог из фрагментов. Пока ты сравниваешь, файлы на диске не меняются.</p>
    {variants.map((v,i)=><div className="tm-row" key={i}>
      <div className="grow"><b>{v.label}</b><small>{v.sha?fmtBytes(v.size)+' · '+v.sha.slice(0,12):'Файл отсутствует'}</small></div>
      {canEdit&&v.sha&&<button className={'btn sm '+(index===i?'primary':'ghost')} onClick={()=>show(i)}>Сравнить</button>}
      <button className={'btn sm '+(value?.index===i?'primary':'')} onClick={()=>set({index:i})}>{value?.index===i?'Выбрано':i===0?'Оставить свой':v.sha?'Взять целиком':'Удалить'}</button>
    </div>)}
    {canEdit?<><div className="tm-compare">
      <label>Итог{value?.text!==undefined?' · отредактирован':''}
        <textarea className="input" aria-label="Итоговый текст" spellCheck={false} value={current} onChange={e=>set({text:current.includes('\r\n')?e.target.value.replace(/\n/g,'\r\n'):e.target.value})}/>
      </label>
      <label>{variants[index].label}
        <textarea className="input" readOnly value={source??''} spellCheck={false}/>
      </label>
    </div>
    {source!==null&&(!diff?<p>Много различий. Скопируй нужные строки в итог вручную.</p>:!diff.length?<p>Тексты совпадают.</p>:<>
      <p>Показаны отличия от итога. После выбора фрагмента список пересчитается.</p>
      <div className="tm-hunks">{diff.slice(0,80).map(({old,next,start,end,line,restore})=><div key={start}>
        <small>Строка {line}{restore?' · вернёт исходный текст':''}</small>
        {!!old&&<pre className="tm-delete">{old}</pre>}
        {!!next&&<pre className="tm-add">{next}</pre>}
        <button className="btn sm" onClick={()=>set({text:current.slice(0,start)+next+current.slice(end)})}>{next?'Взять фрагмент':'Удалить фрагмент'}</button>
      </div>)}{diff.length>80&&<small>Показаны первые 80 отличий</small>}</div>
    </>)}</>:<p>Для двоичных и больших файлов выбери один вариант целиком.</p>}
  </>;
}

export default function Resolve({pending,apply,cancel}){
  const [chosen,setChosen]=useState({}),[n,select]=useState(0);
  const {conflicts,mode}=pending;
  const file=conflicts[n];
  return <Section title={'Один файл изменён по-разному · '+(n+1)+' из '+conflicts.length} icon="layers">
    <select className="input" value={n} onChange={e=>select(Number(e.target.value))}>{conflicts.map((f,i)=><option key={f.id} value={i}>{chosen[f.id]?'✓ ':''}{f.path}</option>)}</select>
    <Compare key={file.id} file={file} value={chosen[file.id]} set={v=>setChosen({...chosen,[file.id]:v})}/>
    <div className="tm-actions">
      <button className="btn ghost" onClick={cancel}>Отмена</button>
      {n>0&&<button className="btn" onClick={()=>select(n-1)}>Назад</button>}
      {n<conflicts.length-1&&<button className="btn" onClick={()=>select(n+1)}>Дальше</button>}
      <div className="grow"/>
      <button className="btn primary" disabled={conflicts.some(f=>!chosen[f.id])} onClick={()=>apply(chosen)}>{mode==='review'?'Подготовить итог для Codex':'Применить в рабочей копии'}</button>
    </div>
  </Section>;
}
