const {execFile} = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const owner='kokkas56', prefix='NotYourSpace-dev-', shared=owner+'/NotYourSpace-team';
const hash=data=>crypto.createHash('sha256').update(data).digest('hex');
const validLogin=s=>typeof s==='string' && /^[a-z0-9][a-z0-9-]{0,38}$/i.test(s);
function idOf(id){
  if(!Number.isSafeInteger(id)||id<1) throw Error('Неверный ID GitHub');
  return id;
}
const personal=id=>owner+'/'+prefix+idOf(id);
const branch=id=>'dev-'+idOf(id);
function label(s){
  const n=String(s||'').trim();
  if(!n || n.length>40 || /[\u0000-\u001f]/.test(n)) throw Error('Имя от 1 до 40 символов');
  return n;
}
function cli(args, body, onCode) {
  return new Promise((resolve,reject)=>{
    const binary=process.platform==='darwin'&&['/opt/homebrew/bin/gh','/usr/local/bin/gh'].find(p=>fs.existsSync(p));
    const child=execFile(binary||require('./gh-binary.cjs').binary(),args,{cwd:os.homedir(),windowsHide:true,timeout:600000,maxBuffer:16000000,
      env:{...process.env,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1',GH_NO_UPDATE_NOTIFIER:'1'}},(err,out,stderr)=>{
      if(!err) return resolve(out.trim());
      const status=Number(stderr?.match(/HTTP (\d+)/)?.[1]);
      const msg=err.code==='ENOENT'?'GitHub CLI недоступен. Проверь установку лаунчера.':
        status===404?'Нет доступа к закрытому репозиторию. Проверь аккаунт и приглашение.':
        status===403?'GitHub отказал в доступе. Проверь права и лимит запросов.':
        'Ошибка GitHub CLI. Проверь вход в GitHub и соединение.';
      reject(Object.assign(Error(msg),{status}));
    });
    if(onCode)require('./gh-binary.cjs').watchLogin(child.stderr,onCode);
    child.stdin.on('error',()=>{});
    child.stdin.end(body);
  });
}
async function api(url,method='GET',data){
  const out=await cli(['api','--hostname','github.com','-X',method,url,...(data?['--input','-']:[])],data?JSON.stringify(data):undefined);
  return out?JSON.parse(out):null;
}
function record(r){
  if(!r?.private||!r.full_name?.startsWith(owner+'/'+prefix)) throw Error('Ожидался закрытый личный репозиторий');
  const data=JSON.parse(r.description||'{}');
  if(personal(data.id)!==r.full_name||!validLogin(data.login)||!/^[a-f0-9]{64}$/.test(data.digest)) throw Error('Неизвестный формат доступа');
  return {id:data.id,login:data.login,name:label(data.name),digest:data.digest,active:data.active===true,repo:r.full_name,v:data.v,grant:data.grant};
}
function description({id,login,name,digest,active,v,grant}){
  const text=JSON.stringify({id,login,name,digest,active,v,grant});
  if(text.length>350)throw Error('Сократи имя участника');
  return text;
}
function grantKey(code){return Buffer.from(code.split('-')[2],'hex');}
function verify(r,user,code){
  const member=record(r);
  if(!member.active||member.id!==user.id||!r.permissions?.push||member.digest!==hash(code)) throw Error('Код отозван или выдан другому аккаунту');
  return member;
}
function checkRepo(r,name){
  if(!r.private||r.full_name!==name||!r.permissions?.push)throw Error('Нужен доступ к закрытому '+name);
}
function service(store,run=cli,request=api,early){
  const friends=require('./team-friends.cjs');
  async function latest(){
    if(!early)return null;
    await early.keys(true);
    const [rel]=await early.releases();
    if(!rel)throw Error('Нет доступной версии NotYourSpace. Проверь ключ автора и соединение.');
    return {v:rel.version,key:await early.keyFor(rel.tag)};
  }
  function wrap(member,code,release){
    if(!release)return;
    member.v=release.v;
    member.grant=early.encrypt(grantKey(code),release.key).toString('base64url');
  }
  async function distribute(expected){
    await admin();
    const list=(await people()).filter(x=>x.active);
    if(!list.length)return 0;
    const release=await latest(),failed=[];
    if(expected&&expected!==release.v)throw Error('GitHub ещё обновляет список выпусков');
    for(const entry of list){
      try{
        const m=record(await meta(entry.repo));
        if(!m.active||m.v>release.v)continue;
        const code=store.getSecret('team-issued-'+m.id);
        if(!code||hash(code)!==m.digest)throw Error();
        wrap(m,code,release);
        await request('repos/'+m.repo,'PATCH',{description:description(m)});
      }catch{failed.push('@'+entry.login);}
    }
    if(failed.length)throw Error('Проверь доступ или перевыдай коды для '+failed.join(', '));
    return list.length;
  }
  const meta=repo=>request('repos/'+repo);
  async function ensureBranch(id,repoInfo){
    const repo=personal(id),name=branch(id);
    checkRepo(repoInfo,repo);
    const base='repos/'+repo;
    try{
      await request(base+'/git/ref/heads/'+name);
    }catch(e){
      if(e.status!==404)throw e;
      const source=await request(base+'/branches/'+encodeURIComponent(repoInfo.default_branch||'main'));
      if(!/^[a-f0-9]{40}$/.test(source.commit?.sha))throw Error('Не найдена исходная ветка участника');
      try{await request(base+'/git/refs','POST',{ref:'refs/heads/'+name,sha:source.commit.sha});}
      catch(err){
        if(err.status!==422)throw err;
        await request(base+'/git/ref/heads/'+name);
      }
    }
    return name;
  }
  async function admin(){
    const user=await request('user');
    if(user.login!==owner||!store.get().authorMode)throw Error('Только автор NotYourSpace под аккаунтом kokkas56');
    checkRepo(await meta(shared),shared);
    return user;
  }
  async function people(){
    const list=JSON.parse(await run(['repo','list',owner,'--limit','1000','--visibility','private','--json','name,description,isPrivate']));
    return list.filter(r=>/^NotYourSpace-dev-\d+$/.test(r.name)&&r.description)
      .map(r=>record({full_name:owner+'/'+r.name,description:r.description,private:r.isPrivate}));
  }
  async function activity(m,touch=false){
    const url='repos/'+m.repo+'/issues';
    const items=await request(url+'?state=all&sort=updated&per_page=100');
    const title='SpaceLauncher '+m.digest.slice(0,12);
    const issue=items.find(i=>i.user.id===m.id&&i.title===title);
    if(!touch)return issue?{used:issue.updated_at,by:issue.user.login}:{};
    if(issue && Date.now()-Date.parse(issue.updated_at)<3600000)return;
    const body='Подключение к команде · '+new Date().toISOString();
    if(issue)await request(url+'/'+idOf(issue.number),'PATCH',{body});
    else await request(url,'POST',{title,body});
  }
  async function members(){
    await admin();
    const result=[];
    for(const m of await people()){
      const {digest,grant,...row}=m;
      const code=store.getSecret('team-issued-'+m.id);
      if(m.active&&code&&hash(code)===digest)row.code=code;
      try{Object.assign(row,await activity(m));}catch{row.unknown=true;}
      result.push({...row,branch:branch(m.id)});
    }
    return result;
  }
  async function issue({name,login}){
    await admin();
    if(!validLogin(login))throw Error('Укажи логин GitHub без @');
    const user=await request('users/'+login);
    if(user.type!=='User'||user.login===owner)throw Error('Нужен личный аккаунт помощника');
    const repo=personal(user.id), member={id:user.id,login:user.login,name:label(name),active:true};
    const code='NYD-'+user.id+'-'+crypto.randomBytes(32).toString('hex').toUpperCase();
    member.digest=hash(code);
    wrap(member,code,await latest());
    let exists;
    try{exists=await meta(repo);}catch(e){if(e.status!==404)throw e;}
    if(!exists)await run(['repo','create',repo,'--private','--add-readme','--disable-wiki','--description',description(member)]);
    else record(exists);
    const repoInfo=await meta(repo);
    checkRepo(repoInfo,repo);
    await request('repos/'+repo+'/actions/permissions','PUT',{enabled:false});
    await ensureBranch(user.id,repoInfo);
    if(exists)await request('repos/'+repo,'PATCH',{description:description(member)});
    store.setSecret('team-issued-'+user.id,code);
    try{
      for(const target of (early?.masterNow?[repo,shared,friends.repo]:[repo,shared])){
        const invites=await request('repos/'+target+'/invitations?per_page=100');
        if(!invites.some(i=>i.invitee?.id===user.id))
          await request('repos/'+target+'/collaborators/'+user.login,'PUT',{permission:'push'});
      }
    }catch(e){
      throw Error('Код создан, но приглашения отправлены не полностью. Обнови список и перевыдай код или отзови доступ. '+e.message);
    }
    return {...member,repo,code};
  }
  async function edit({id,name,revoke}){
    await admin();
    const repo=personal(id),m=record(await meta(repo));
    if(revoke){m.active=false;delete m.v;delete m.grant;}
    else m.name=label(name);
    await request('repos/'+repo,'PATCH',{description:description(m)});
    if(!revoke)return;
    store.setSecret('team-issued-'+id,null);
    const account=await request('user/'+id);
    if(account.id!==id||!validLogin(account.login))throw Error('Проверь аккаунт в GitHub');
    const errors=[];
    for(const target of (early?.masterNow?[repo,shared,friends.repo]:[repo,shared])){
      try{
        const base='repos/'+target;
        for(const i of await request(base+'/invitations?per_page=100'))
          if(i.invitee?.id===id)await request(base+'/invitations/'+idOf(i.id),'DELETE');
        await request(base+'/collaborators/'+account.login,'DELETE');
      }catch(e){errors.push(target);}
    }
    if(errors.length)throw Error('Код выключен. Повтори отзыв прав GitHub для '+errors.join(', '));
  }
  async function access(code,activate=false,touch=false){
    if(store.get().authorMode){const u=await admin();return {...u,owner:true,repo:shared,name:u.login};}
    const user=await request('user');
    const repo=personal(user.id);
    code=String(code||store.getSecret('team-access')||'').trim().toUpperCase();
    if(!/^NYD-\d+-[A-F0-9]{64}$/.test(code)||Number(code.split('-')[1])!==user.id)throw Error('Нужен код разработчика для @'+user.login);
    if(activate){
      const invites=await request('user/repository_invitations?per_page=100');
      for(const inv of invites)if([repo,shared].includes(inv.repository.full_name)&&inv.repository.private)
        await request('user/repository_invitations/'+idOf(inv.id),'PATCH');
    }
    const m=verify(await meta(repo),user,code);
    checkRepo(await meta(shared),shared);
    if(early&&m.grant&&Number.isSafeInteger(m.v)){
      const key=early.decrypt(grantKey(code),Buffer.from(m.grant,'base64url'));
      const grant='VKV-'+m.v+'-'+key.toString('base64url');
      if(!(store.getSecret('earlyCodes')||[]).includes(grant))await early.redeem(grant);
    }
    if(activate||touch)await activity(m,true);
    if(activate)store.setSecret('team-access',code);
    return {...m,login:user.login,owner:false};
  }
  // Read-only picker check, even when the active profile is a local game.
  async function previewAccess(author){
    const code=store.getSecret('team-access');
    if(!author&&!code)return null;
    const user=await request('user');
    if(author){
      if(user.login!==owner)return null;
    }else{
      if(!/^NYD-\d+-[A-F0-9]{64}$/.test(code))return null;
      verify(await meta(personal(user.id)),user,code);
    }
    checkRepo(await meta(shared),shared);
    return {owner:author,id:user.id};
  }
  async function inbox(me,onlyShared=false){
    const sources=[{repo:shared}];
    if(!onlyShared && me.owner)sources.push(...(await people()).filter(x=>x.active));
    else if(!onlyShared)sources.push(me);
    const all=[];
    for(const source of sources){
      const releases=[];
      for(let page=1;;page++){
        const batch=await request('repos/'+source.repo+'/releases?per_page=100'+(page===1?'':'&page='+page));
        releases.push(...batch);
        if(batch.length<100)break;
      }
      for(const r of releases){
        const dev=source.repo===shared?Number(/^nys-dev-([0-9]{6})$/.exec(r.tag_name)?.[1])||0:0;
        if((!dev&&!/^nys-[0-9a-f]{24}$/.test(r.tag_name))||r.draft||!r.prerelease)continue;
        const a=r.assets.find(x=>x.name==='proposal.bin');
        if(!a||!/^sha256:[a-f0-9]{64}$/.test(a.digest)||a.uploader.id!==r.author.id||
          (source.id&&r.author.id!==source.id))continue;
        all.push({dev,repo:source.repo,tag:r.tag_name,hash:a.digest.slice(7),title:String(r.name||'').slice(0,90),
          by:r.author.login,uid:r.author.id,date:r.published_at,summary:String(r.body||'').slice(0,350),size:a.size});
      }
    }
    return all.sort((a,b)=>b.date.localeCompare(a.date));
  }
  async function upload(me,team,title,summary,file,tag,changes=[]){
    const repo=team?shared:me.repo;
    const info=await meta(repo);
    checkRepo(info,repo);
    const target=[];
    if(!team){
      if(repo!==personal(me.id)||!/^nys-[0-9a-f]{24}$/.test(tag))throw Error('Неверный адрес предложения');
      verify(info,me,store.getSecret('team-access'));
      const name=await ensureBranch(me.id,info);
      const entry={title,summary,tag,sha256:hash(fs.readFileSync(file)),files:changes.map(({path,old,sha,size})=>({path,old,sha,size}))};
      const commit=await request('repos/'+repo+'/contents/proposals/'+tag+'.json','PUT',{
        branch:name,message:title,content:Buffer.from(JSON.stringify(entry,null,2)).toString('base64')
      });
      if(!/^[a-f0-9]{40}$/.test(commit.commit?.sha))throw Error('GitHub не подтвердил запись в личную ветку');
      target.push('--target',commit.commit.sha);
    }
    await run(['release','create',tag,file,'--repo',repo,...target,'--prerelease','--latest=false','--title',title,'--notes',summary]);
    return repo;
  }
  async function download(row,dir){
    await run(['release','download',row.tag,'--repo',row.repo,'--pattern','proposal.bin','--dir',dir]);
    const file=path.join(dir,'proposal.bin');
    if(fs.statSync(file).size!==row.size)throw Error('Загружен неполный файл');
    const buf=fs.readFileSync(file);
    if(hash(buf)!==row.hash)throw Error('Файл предложения изменился');
    return buf;
  }
  async function trial(){
    checkRepo(await meta(shared),shared);
    const tag='test-5';
    const r=await request('repos/'+shared+'/releases/tags/'+tag);
    const a=r.assets.find(x=>x.name==='proposal.bin');
    if(r.tag_name!==tag||!r.prerelease||r.draft||r.author.login!==owner||!a||a.uploader.id!==r.author.id||
        a.size>268435456||!/^sha256:[a-f0-9]{64}$/.test(a.digest))throw Error('Проверь выпуск тестовой сборки №5');
    return {repo:shared,tag,uid:r.author.id,hash:a.digest.slice(7),size:a.size};
  }
  return {friends:early?.masterNow?friends.publisher({request,run,early,download}):null,access,previewAccess,members,issue,edit,inbox,upload,download,distribute,trial,
    login:async onCode=>{
      await run(['auth','login','--hostname','github.com','--git-protocol','https','--web','--skip-ssh-key'],undefined,onCode);
      return (await request('user')).login;
    }};
}
module.exports={service,hash,verify,personal,shared};
