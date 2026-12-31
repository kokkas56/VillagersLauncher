const path=require('node:path');
const f=require('./team-files.cjs');
const {shared}=require('./team-github.cjs');
function series(rows){
  const list=rows.filter(r=>r.repo===shared&&r.dev).sort((a,b)=>a.dev-b.dev);
  const seen=new Set();
  for(const [i,r] of list.entries()){
    if(r.dev!==i+1||seen.has(r.hash))throw Error('Нарушена история командных выпусков. Проверь закрытые релизы GitHub.');
    seen.add(r.hash);
  }
  return list;
}
function channel(w){
  const file=path.join(w.dir,'dev-releases.json');
  const log=f.read(file,[]);
  function pending(rows){
    const all=series(rows);
    if(log.some((hash,i)=>all[i]?.hash!==hash))throw Error('История предварительных выпусков изменилась. Проверь GitHub.');
    return all.slice(log.length);
  }
  function mark(row){
    if(row.dev!==log.length+1)throw Error('Обнови командную копию перед выпуском.');
    log.push(row.hash);f.save(file,log);
  }
  return {pending,mark,number:log.length,reset:()=>f.save(file,[])};
}
// Consecutive changes to a file form one change only when their hashes match.
// Divergent edits remain separate for the author's conflict resolver.
function combine(items){
  const sorted=items.slice().sort((a,b)=>(a.dev||Infinity)-(b.dev||Infinity));
  const last=new Map(),out=[];
  for(const item of sorted){
    if(!item.dev){out.push(item);continue;}
    const next={...item,files:[]};
    for(const entry of item.files){
      const prev=last.get(entry.path);
      let file=entry;
      if(prev&&prev.sha===entry.old){
        prev.skip=true;
        file={...entry,old:prev.old};
      }
      const copy={...file};
      next.files.push(copy);
      last.set(entry.path,copy);
    }
    out.push(next);
  }
  return out.map(item=>({...item,files:item.files.filter(x=>!x.skip&&x.old!==x.sha)}));
}
module.exports={series,channel,combine};
