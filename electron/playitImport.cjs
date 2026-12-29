const fs=require('node:fs');
function agentKey(text){
  const value=typeof text==='string'?text.trim():'';
  const hex=/^(?:[a-f0-9]{2}){16,256}$/i;
  if(hex.test(value))return value;
  const lines=value.split(/\r?\n/).filter(line=>/^\s*secret_key\s*=/.test(line));
  if(lines.length===1){
    const key=/^\s*secret_key\s*=\s*(["'])([a-f0-9]+)\1\s*(?:#.*)?$/i.exec(lines[0])?.[2];
    if(key&&hex.test(key))return key;
  }
  throw Error('Нужен Secret Key агента Playit или его playit.toml. Адрес, пароль и ключ VKS1 не подходят.');
}
async function pickFile(dialog,win){
  const result=await dialog.showOpenDialog(win,{
    title:'Выбери файл агента Playit',properties:['openFile'],
    filters:[{name:'Playit (playit.toml)',extensions:['toml']}]
  });
  if(result.canceled)return null;
  const file=result.filePaths[0];
  try{
    const info=fs.lstatSync(file);
    if(!info.isFile()||info.size>65536||!file.toLowerCase().endsWith('.toml'))throw Error();
    return agentKey(fs.readFileSync(file,'utf8'));
  }catch{throw Error('Не удалось прочитать ключ из выбранного playit.toml. Проверь файл и права доступа.');}
}
module.exports={agentKey,pickFile};
