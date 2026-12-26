const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');

const digest='0f91a3524706cd8dd4842ba269d972952683e5380dbf73c86330195e7a6e8cab';
let checked;
function binary(resources=process.resourcesPath){
  if(process.platform!=='win32')return 'gh';
  const file=resources&&path.join(resources,'github-cli','gh.exe');
  if(!file||(!fs.existsSync(file)&&!require('electron').app?.isPackaged))return 'gh';
  if(checked===file)return file;
  if(!fs.existsSync(file)||crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==digest)
    throw Error('Встроенный GitHub CLI повреждён. Переустанови лаунчер из официального выпуска.');
  checked=file;
  return file;
}
function watchLogin(stream,onCode){
  let pending='',sent=false;
  stream.on('data',chunk=>{
    if(sent)return;
    pending=(pending+chunk.toString()).replace(/\x1b\[[\d;]*m/g,'').slice(-2048);
    const m=pending.match(/one-time code(?:\s*\(|:\s*)([A-Z0-9]{4}-[A-Z0-9]{4})/i);
    if(!m)return;
    sent=true;pending='';
    onCode(m[1]);
  });
}
module.exports={binary,watchLogin,digest};
