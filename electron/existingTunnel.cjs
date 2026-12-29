const dns = require('node:dns').promises;
function normalize(value) {
  const match=typeof value==='string' && value.trim().toLowerCase().match(/^([a-z0-9.-]+)(?::([0-9]{1,5}))?$/);
  if(!match || match[1].length>253 || !/\.(ply\.gg|playit\.gg|playit\.pub|joinmc\.link|gl\.joinmc\.link|craft\.link)$/.test(match[1]) ||
    match[1].split('.').some(s=>!s||s.length>63||s.startsWith('-')||s.endsWith('-')) ||
    (match[2] && (+match[2]<1||+match[2]>65535)))
    throw Error('Вставь публичный адрес из Copy address в Playit, без ссылки на сайт.');
  return match[1]+(match[2]?':'+Number(match[2]):'');
}
async function checkAddress(value,marker,signal,ping,resolve=name=>dns.resolveSrv(name)){
  const [host,port]=normalize(value).split(':');
  let dest=host+':'+(port||25565);
  if(!port){
    try{
      const records=await resolve('_minecraft._tcp.'+host);
      const srv=records.sort((a,b)=>a.priority-b.priority)[0];
      if(srv)dest=normalize(srv.name.replace(/\.$/,'')+':'+srv.port);
    }catch(e){
      if(!['ENODATA','ENOTFOUND','ESERVFAIL','EREFUSED','ETIMEOUT'].includes(e.code))throw e;
    }
  }
  signal.throwIfAborted();
  const result=await ping(dest,6000,host,signal);
  signal.throwIfAborted();
  if(!result.online || result.version!==marker){
    throw Error((result.online?'Адрес ведёт мимо подтверждения входа.':'Не удалось проверить адрес.')+
      ' В Playit открой Origin Configuration и укажи 127.0.0.1:25576 без Proxy Protocol. Запусти агент этого туннеля на том же ПК.');
  }
}
module.exports={normalize,checkAddress};
