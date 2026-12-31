const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const files=require('./team-files.cjs');
const repo='kokkas56/NotYourSpace-friends',shared='kokkas56/NotYourSpace-team';
const derive=key=>crypto.createHmac('sha256',key).update('NotYourSpace/friends/1').digest();
const tag=(id,n)=>'friend-'+id+'-'+String(n).padStart(6,'0');
function identity(store,early,master){
  if(!master||!early.parseCode)return null;
  for(const raw of store.getSecret('earlyCodes')||[]){
    const c=early.parseCode(raw);
    if(c?.kind==='friend'&&c.id===master.id&&crypto.createHmac('sha256',c.key).update('vk-early-check').digest('hex').slice(0,16)===master.check)
      return {id:'friends-'+c.id,mid:c.id,key:derive(c.key),friend:true,owner:false,name:'Друг'};
  }
  return null;
}
function reader(early,fetchRaw){
  let cache;
  async function inbox(me){
    if(cache?.id===me.mid&&Date.now()-cache.time<60000)return cache.rows;
    const rows=[];
    for(let page=1;;page++){
      const res=await fetchRaw('https://api.github.com/repos/'+repo+'/releases?per_page=100&page='+page,{cache:'no-store',signal:AbortSignal.timeout(20000)});
      if(!res.ok)throw Error('Список обновлений друзей недоступен. HTTP '+res.status);
      const data=await res.json();
      for(const r of data){
        if(!r.tag_name.startsWith('friend-'+me.mid+'-')||r.draft||!r.prerelease)continue;
        const row=JSON.parse(early.decrypt(me.key,Buffer.from(r.body.trim(),'base64url')).toString());
        if(!Number.isSafeInteger(row.dev)||row.dev<1||tag(me.mid,row.dev)!==r.tag_name||
          !/^[a-f0-9]{64}$/.test(row.hash)||!Number.isSafeInteger(row.size)||row.size<1||row.size>files.MAX+2097152||
          !r.assets.some(a=>a.name==='update.enc'&&a.size===row.size+28&&a.uploader.id===r.author.id))
          throw Error('Повреждён выпуск друзей');
        rows.push({...row,repo:shared,tag:r.tag_name,by:r.author.login});
      }
      if(data.length<100)break;
    }
    cache={id:me.mid,time:Date.now(),rows};
    return rows;
  }
  async function download(me,row){
    if(row.tag!==tag(me.mid,row.dev))throw Error('Неверный выпуск');
    const res=await fetchRaw('https://github.com/'+repo+'/releases/download/'+row.tag+'/update.enc',{signal:AbortSignal.timeout(600000)});
    if(!res.ok||Number(res.headers.get('content-length'))>row.size+28)throw Error('Не удалось скачать обновление друзей');
    const blob=early.decrypt(me.key,Buffer.from(await res.arrayBuffer()));
    if(blob.length!==row.size||files.hash(blob)!==row.hash)throw Error('Повреждено обновление друзей');
    return blob;
  }
  return {inbox,download};
}
function publisher({request,run,early,download}){
  const base='repos/'+repo,config='repos/'+shared+'/contents/friends-channel.json';
  async function setup(owner){
    const master=(await early.keys()).master;
    if(!master||!/^\w+$/.test(master.id))throw Error('Нет действующего кода дружбы');
    let current;
    try{current=await request(config);}catch(e){if(e.status!==404)throw e;}
    if(owner){
      const local=early.masterNow();
      if(local?.id!==master.id)throw Error('Проверь мастер-ключ автора');
      if(crypto.createHmac('sha256',Buffer.from(local.key,'base64url')).update('vk-early-check').digest('hex').slice(0,16)!==master.check)throw Error('Ключ автора устарел');
      const info=await request('repos/'+shared);
      if(!info.private||info.full_name!==shared||!info.permissions.admin)throw Error('Проверь закрытый репозиторий команды');
      const value={id:master.id,key:derive(Buffer.from(local.key,'base64url')).toString('base64url')};
      const content=Buffer.from(JSON.stringify(value)).toString('base64');
      if(current?.content.replace(/\s/g,'')!==content)
        await request(config,'PUT',{message:'Configure encrypted friend previews',content,sha:current?.sha});
      return value;
    }
    const value=JSON.parse(Buffer.from(current?.content||'e30=','base64').toString());
    if(value.id!==master.id||!/^[-_a-zA-Z0-9]{43}$/.test(value.key))throw Error('Автору нужно открыть «Команда» в обновлённом лаунчере');
    return value;
  }
  async function mirror(me,rows,dir){
    if(!rows.length)return;
    const {id,key:encoded}=await setup(me.owner);
    const key=Buffer.from(encoded,'base64url');
    if(!me.owner){
      const invites=await request('user/repository_invitations?per_page=100');
      for(const inv of invites)if(inv.repository.full_name===repo&&Number.isSafeInteger(inv.id))
        await request('user/repository_invitations/'+inv.id,'PATCH');
    }
    const info=await request(base);
    if(info.full_name!==repo||!info.permissions.push)throw Error('Нет доступа к каналу друзей');
    const existing=new Map();
    for(let page=1;;page++){
      const batch=await request(base+'/releases?per_page=100&page='+page);
      for(const r of batch)if(!r.draft&&r.prerelease)existing.set(r.tag_name,r);
      if(batch.length<100)break;
    }
    for(const row of rows){
      const name=tag(id,row.dev),prev=existing.get(name);
      const valid=r=>JSON.parse(early.decrypt(key,Buffer.from(r.body.trim(),'base64url')).toString()).hash===row.hash&&
        r.assets.some(a=>a.name==='update.enc'&&a.size===row.size+28);
      if(prev){
        if(!valid(prev))throw Error('Проверь выпуск друзей №'+row.dev);
        continue;
      }
      const tmp=fs.mkdtempSync(path.join(dir,'friend-'));
      try{
        const blob=await download(row,tmp);
        if(files.hash(blob)!==row.hash||files.decode(blob,row.uid).dev!==row.dev)throw Error('Проверь файл выпуска');
        const asset=path.join(tmp,'update.enc');
        fs.writeFileSync(asset,early.encrypt(key,blob));
        const notes=early.encrypt(key,Buffer.from(JSON.stringify(row))).toString('base64url');
        try{await run(['release','create',name,asset,'--repo',repo,'--prerelease','--latest=false','--title','Preview '+row.dev,'--notes',notes]);}
        catch(e){if(!valid(await request(base+'/releases/tags/'+name)))throw e;}
      }finally{fs.rmSync(tmp,{force:true,recursive:true});}
    }
  }
  return {setup,mirror};
}
module.exports={repo,identity,reader,publisher};
