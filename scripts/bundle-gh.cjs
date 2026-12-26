const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const Zip=require('adm-zip');
const {digest}=require('../electron/gh-binary.cjs');
const version='2.108.0';
const archive='gh_'+version+'_windows_amd64.zip';
const url='https://github.com/cli/cli/releases/download/v'+version+'/'+archive;
const checksum='fbf16c540c4c167fd0b55da15e52cd62ee47a36bdb54e3092583699eff301ef7';
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
async function bundle({electronPlatformName}){
  if(electronPlatformName!=='win32')return;
  const dir=path.join(__dirname,'..','.gh-build');
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,archive);
  let bytes=fs.existsSync(file)&&fs.readFileSync(file);
  if(!bytes||sha(bytes)!==checksum){
    const res=await fetch(url,{signal:AbortSignal.timeout(180000)});
    if(!res.ok)throw Error('GitHub CLI download HTTP '+res.status);
    bytes=Buffer.from(await res.arrayBuffer());
    if(sha(bytes)!==checksum)throw Error('Unexpected GitHub CLI archive digest');
    fs.writeFileSync(file,bytes);
  }
  const zip=new Zip(bytes),exe=zip.readFile('bin/gh.exe'),license=zip.readFile('LICENSE');
  if(!license?.length||!exe||sha(exe)!==digest)throw Error('Unexpected GitHub CLI distribution');
  const binary=path.join(dir,'gh.exe');
  fs.writeFileSync(binary,exe);
  fs.writeFileSync(path.join(dir,'LICENSE.txt'),license);
  if(process.platform==='win32'){
    const env={...process.env,PATH:'',GH_NO_UPDATE_NOTIFIER:'1'};
    const run=(...args)=>execFileSync(binary,args,{encoding:'utf8',env,windowsHide:true});
    if(!run('--version').includes('gh version '+version+' ')||!run('auth','login','--help').includes('--web'))throw Error('GitHub CLI smoke check failed');
  }
  console.log('Verified GitHub CLI '+version+' for Windows x64');
}
module.exports=bundle;
if(require.main===module)bundle({electronPlatformName:'win32'}).catch(e=>{console.error(e.message);process.exitCode=1;});
