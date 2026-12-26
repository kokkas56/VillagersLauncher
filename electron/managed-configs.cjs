// Files managed by future NotYourSpace releases. Existing seed manifests
// (including #4) still keep the original first-install-only behaviour.
const keys=new Map([
  ['config/betterdays-common.toml',['enableSleepFeature','displayBedClock']],
  ['config/c2me.toml',['allowThreadedFeatures']],
  ['config/everycomp-hazardous.toml',['blacklist']],
  ['config/vanillabackport-client.toml',['falling_leaves']],
  ['config/pickupnotifier/pickupnotifier-client.toml',['include_items','include_experience','include_arrows']]
]);
function assignments(text){
  let section='';
  const values=new Map();
  for(const [index,line] of text.split(/\r?\n/).entries()){
    const header=line.match(/^\s*(\[[^\]]+\])/);
    if(header)section=header[1];
    const m=line.match(/^(\s*([\w.-]+)\s*=\s*)(.*)$/);
    if(m)values.set(section+'\0'+m[2],{index,name:m[2],prefix:m[1],value:m[3]});
  }
  return values;
}
// On a customized installation retain e.g. HUD position and particle count.
// For an incompatible schema, use the new complete file after backing up.
function merge(name,local,incoming,previous){
  const wanted=keys.get(name);
  if(!wanted||local===previous)return incoming;
  const before=assignments(local),after=assignments(incoming);
  const old=previous&&assignments(previous);
  const lines=local.split(/\r?\n/);
  let count=0;
  for(const [id,row] of after){
    if(!wanted.includes(row.name)&&(!old||old.get(id)?.value===row.value))continue;
    const here=before.get(id);
    if(!here||[here,row].some(r=>/^\s*\[/.test(r.value)&&!/\]\s*(#.*)?$/.test(r.value)))return incoming;
    lines[here.index]=here.prefix+row.value;
    count++;
  }
  return count?lines.join(local.includes('\r\n')?'\r\n':'\n'):incoming;
}
module.exports={managed:name=>keys.has(name),merge};
