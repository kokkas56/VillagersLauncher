// node scripts/shader-patches.cjs <official ZIP folder> <author shaderpacks>
// Store only differences from official Modrinth downloads and initial settings.
const fs = require('fs'), path = require('path'), Zip = require('adm-zip');
const [official, author] = process.argv.slice(2);
const read = file => Object.fromEntries(new Zip(file).getEntries().filter(e => !e.isDirectory).map(e => [e.entryName,e.getData()]));
function delta(base, files) {
  const ops = {};
  for (const [file, buf] of Object.entries(files)) {
    const source = base[file];
    if (source && source.equals(buf)) continue;
    if (!source) { ops[file] = buf.toString('base64'); continue; }
    const lines = source.toString('latin1').split('\n');
    const index = new Map(lines.map((line,i) => [line,i]));
    ops[file] = buf.toString('latin1').split('\n').map(line => index.get(line) ?? line);
  }
  for (const name in base) if (!(name in files)) ops[name] = null;
  return ops;
}
const re = read(path.join(official,'ComplementaryReimagined_r5.7.1.zip'));
const un = read(path.join(official,'ComplementaryUnbound_r5.7.1.zip'));
const ht = 'ComplementaryUnbound_r5.7.1_HTFC4_edition';
const settings = {};
for(const name of ['NYS-Combat-r5.7.1','ComplementaryReimagined_r5.7.1 + EuphoriaPatches_1.8.6','ComplementaryUnbound_r5.7.1 + EuphoriaPatches_1.8.6','ItsNotYourSpace-Shaders-Proto77.zip']){
  settings[name+'.txt'] = fs.readFileSync(path.join(author,name+'.txt'),'utf8').split(/\r?\n/).filter(s=>/^[\w]+=[\w.\-]+$/.test(s)).join('\n')+'\n';
}
const patch = {
  ht:delta(un,{...un,'shaders/block.properties':fs.readFileSync(path.join(author,ht,'shaders/block.properties'))}),
  orbit:delta(re,read(path.join(author,'NYS-Combat-Orbit-1.zip'))),
  settings
};
fs.writeFileSync(path.join(__dirname,'../electron/shaders.json.gz'),require('zlib').gzipSync(JSON.stringify(patch)));
