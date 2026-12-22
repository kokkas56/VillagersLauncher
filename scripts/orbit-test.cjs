const fs=require('fs'),p=require('path'),a=require('assert/strict'),os=require('os'),crypto=require('crypto');
const root=fs.mkdtempSync(p.join(os.tmpdir(),'orbit-'));
const el=require.resolve('electron');
require.cache[el]={exports:{app:{getPath:()=>root},safeStorage:{isEncryptionAvailable:()=>false}}};
const store=require('../electron/store.cjs'),pr=require('../electron/profiles.cjs');
const source=p.join(root,'src'),dest=p.join(root,'dest'),old=p.join(root,'old');
function put(r,file,b){const f=p.join(r,file);fs.mkdirSync(p.dirname(f),{recursive:true});fs.writeFileSync(f,b)}
store.set({gameDir:old,authorMode:false,authorSourceDir:old,accounts:[{name:'Test'}]});
fs.mkdirSync(source);fs.mkdirSync(old);
a.throws(()=>store.profiles.select(store.get(),old));
a.throws(()=>pr.separate(old,p.join(old,'x')));
a.throws(()=>pr.separate(p.dirname(old),old));
store.profiles.select(store.get(),source);
const id=require.resolve('../electron/store.cjs');delete require.cache[id];
const s=require(id);a.equal(s.get().minecraftVersion,'1.20.1');a.equal(s.get().accounts[0].name,'Test');
a.throws(()=>s.set({gameDir:old}));a.throws(()=>s.set({packRepo:'bad'}));
const custom=p.join(root,'local');
fs.mkdirSync(custom);
a.throws(()=>s.profiles.select(s.get(),old,null,{forge:true,name:'bad'}));
s.profiles.select(s.get(),custom,null,{forge:true,name:'Test'});
const local=pr.init(s.DATA_DIR,s.DEFAULTS);
a(local.local&&local.sky);
a.equal(local.list().length,3);
a.throws(()=>local.validate({gameDir:source}));
local.select(s.get(),null,'forge');
const pack=require('../electron/pack.cjs'),net=require('../electron/net.cjs'),early=require('../electron/early.cjs');
const master={id:'123abc',key:crypto.randomBytes(32).toString('base64url')};
s.setSecret('earlyMasters',[master]);s.setSecret('githubToken','test');s.set({authorMode:true});
const jar='mods/notyourspace-1.20.1-demo.jar';
put(source,jar,'demo');put(source,'saves/world/level.dat','never');put(source,'options.txt','never');put(source,'config/secret.json','never');
put(source,'.villagers/defaults','["config/client.toml"]');put(source,'.villagers/preset/config/client.toml','default');
require('../electron/archive.cjs').connect=async()=>({
 api:async(method,url,token,body)=>(await net.fetchRaw('https://api.github.com'+url,{method,body:JSON.stringify(body)})).json(),
 upload:async(n,r,file,body)=>(await net.fetchRaw('https://uploads.github.com/repos/'+n+'/releases/'+r.id+'/assets?name='+file,{method:'POST',body})).json()
});
let interrupted=false,login='visitor';
const assets={},db={};
net.fetchRaw=async(url,o={})=>{
 const u=new URL(url),name=u.searchParams.get('name')||u.pathname.split('/').pop();
 const json=x=>Response.json(x);
 if(u.pathname==='/user')return json({login});
 const priv=url.includes('NotYourSpace-pack');
 a(!url.includes('MineVillagers-pack'));
 if(u.hostname==='uploads.github.com'){
   if(!priv){a(name.endsWith('.enc'));assets[name]=o.body}
   return json({size:o.body.length});
 }
 if(u.hostname==='github.com' && name==='part-1.enc' && !interrupted){interrupted=true;throw Error('Network lost')}
 if(u.hostname==='github.com') return new Response(assets[name]);
 if(url.includes('/contents/')){
   if(o.method==='PUT'){db[name]=JSON.parse(Buffer.from(JSON.parse(o.body).content,'base64'));return json({})}
   return db[name]?json(db[name]):new Response('',{status:404});
 }
 if(name==='releases')return json(o.method==='POST'?{id:1}:[]);
 return json({private:priv,permissions:{push:true},full_name:u.pathname.slice(7)});
};
(async()=>{
 await a.rejects(pack.publish({title:'test'},()=>{}),/kokkas56/);
 a.deepEqual(assets,{});login='kokkas56';
 await pack.publish({title:'test'},()=>{});
 s.set({authorMode:false,gameDir:dest});s.setSecret('earlyMasters',[]);s.setSecret('githubToken',null);early.reset();
 await a.rejects(pack.chosenManifest);
 await a.rejects(early.redeem('VKF-'+master.id+'-'+crypto.randomBytes(32).toString('base64url')));
 await early.redeem('VKF-'+master.id+'-'+master.key);
 const m=await pack.chosenManifest();a.equal(m.files.length,2);
 const part=assets['part-1.enc'];part[16]^=1;
 await a.rejects(pack.sync(m,dest,()=>{}));a(interrupted);a(!fs.existsSync(p.join(dest,jar)));part[16]^=1;
 await pack.sync(m,dest,()=>{});a.equal(fs.readFileSync(p.join(dest,jar),'utf8'),'demo');
 put(dest,'config/client.toml','custom');put(dest,'options.txt','mine');
 await pack.sync(m,dest,()=>{},{verify:true});
 a.equal(fs.readFileSync(p.join(dest,'config/client.toml'),'utf8'),'custom');a.equal(fs.readFileSync(p.join(dest,'options.txt'),'utf8'),'mine');
 s.profiles.select(s.get());delete require.cache[id];a.equal(require(id).get().gameDir,old);
 console.log('OK: switch, isolated settings, fake GitHub, VKF, tamper rejection, sync, recheck, restore');
})().catch(e=>{console.error(e);process.exitCode=1});
