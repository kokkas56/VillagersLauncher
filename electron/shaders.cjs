const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {promisify} = require('util');
const execFile = promisify(require('child_process').execFile);

const re = 'ComplementaryReimagined_r5.7.1';
const un = 'ComplementaryUnbound_r5.7.1';
const ht = un + '_HTFC4_edition';
const ep = ' + EuphoriaPatches_1.8.6';
const combat = 'NYS-Combat-r5.7.1';
const orbit = 'NYS-Combat-Orbit-1.zip';
const art = 'NYS Art - Unbound 5.7.1 (EP 1.8.6)';
const packs = [re, ht, combat, orbit, re+ep, un+ep, art];

// Apply only Art's edits to a freshly generated, pinned Unbound tree.
// Positive lengths copy, negative lengths skip. Strings insert new text.
function buildArt(output, patch) {
  const root = path.join(output, art);
  fs.cpSync(path.join(output, un+ep), root, {recursive:true, force:false, errorOnExist:true});
  const hash = value => crypto.createHash('sha256').update(value).digest('hex');
  for (const [file, {base, result, ops}] of Object.entries(patch.edits)) {
    const target = path.join(root, file);
    const input = fs.readFileSync(target, 'utf8').replace(/\r/g, '');
    if (hash(input) !== base) throw Error('NYS Art · другая версия '+file);
    let at = 0, text = '';
    for (const op of ops) {
      if (typeof op === 'string') text += op;
      else {
        if (op > 0) text += input.slice(at, at+op);
        at += Math.abs(op);
      }
    }
    if (at !== input.length || hash(text) !== result) throw Error('NYS Art · ошибка сборки '+file);
    fs.writeFileSync(target, text);
  }
}
const sources = [
  [re+'.zip', 'HVnmMxH1/versions/836bPNGo', '24a20634a7832d422d3cd5023be16829f26840e25c69404dd418306ea79f63f0', 522970],
  [un+'.zip', 'R6NEzAwj/versions/d8rcvDTp', '5cbf4d99bc7ce4f0df5c15974d276e0949bf6974d48d88a77d5e307b0b9be8af', 522973],
  ['EuphoriaPatcher-1.8.6-r5.7.1-forge.jar', '4H6sumDB/versions/m1F9rztV', '0cb6eeeb379c78459d28fa2f1e4ee44b0bdb43617dc6e9e202f3be4da1610a85', 2779410]
];

function patched(file, ops) {
  const Zip = require('adm-zip');
  const zip = new Zip(file);
  for (const [key, change] of Object.entries(ops)) {
    if (change === null) zip.deleteFile(key);
    else if (typeof change === 'string') zip.addFile(key, Buffer.from(change,'base64'));
    else {
      const lines = zip.readFile(key).toString('latin1').split('\n');
      const updated = change.map(line => typeof line === 'number' ? lines[line] : line);
      zip.updateFile(key, Buffer.from(updated.join('\n'),'latin1'));
    }
  }
  return zip;
}

async function install(game, javaPath, progress) {
  const net = require('./net.cjs');
  const dest = path.join(game,'shaderpacks');
  const missing = packs.filter(name => !fs.existsSync(path.join(dest,name)));
  if (!missing.length) return;
  const report = text => progress({stage:'pack',text,indeterminate:true});
  const cache = path.join(game,'.villagers','shader-cache');
  fs.mkdirSync(cache,{recursive:true});
  fs.mkdirSync(dest,{recursive:true});
  const work = fs.mkdtempSync(path.join(cache,'install-'));
  const output = path.join(work,'output');
  const patches = JSON.parse(require('zlib').gunzipSync(fs.readFileSync(path.join(__dirname,'shaders.json.gz'))));
  try {
    const needEP = missing.some(n => n.endsWith(ep) || n === art);
    const files = [];
    for (const [name,id,sha256,size] of sources) {
      if (!needEP && name.endsWith('.jar')) continue;
      const file = path.join(cache,name);
      report('Шейдеры · '+name);
      if (!fs.existsSync(file) || crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== sha256)
        await net.downloadFile('https://cdn.modrinth.com/data/'+id+'/'+name,file,{sha256,size,retries:2});
      files.push(file);
    }
    const [base,unbound,patcher] = files;
    const Zip = require('adm-zip');
    fs.mkdirSync(output);
    if (missing.includes(re)) new Zip(base).extractAllTo(path.join(output,re));
    if (missing.includes(combat)) new Zip(base).extractAllTo(path.join(output,combat));
    if (missing.includes(ht)) patched(unbound,patches.ht).extractAllTo(path.join(output,ht));
    if (missing.includes(orbit)) patched(base,patches.orbit).writeZip(path.join(output,orbit));
    if (needEP) {
      report('Шейдеры · Euphoria Patches 1.8.6');
      const helper = path.join(work,'ShaderSetup.jar');
      fs.copyFileSync(path.join(__dirname,'ShaderSetup.jar'),helper);
      const cli = javaPath.replace(/javaw\.exe$/i,'java.exe');
      await execFile(fs.existsSync(cli)?cli:javaPath,['-cp',helper+path.delimiter+patcher,'ShaderSetup',base,unbound],
        {cwd:work,windowsHide:true,timeout:120000});
    }
    if (missing.includes(art)) {
      const patch = require('./art-shader.json');
      buildArt(output, patch);
      patches.settings[art+'.txt'] = patch.settings;
    }
    for (const name of missing) {
      const src = path.join(output,name);
      if (name===orbit ? !new Zip(src).getEntry('shaders/shaders.properties') : !fs.existsSync(path.join(src,'shaders','shaders.properties')))
        throw Error('Не удалось подготовить '+name);
    }
    for (const name of missing) {
      const target = path.join(dest,name);
      if (!fs.existsSync(target)) fs.renameSync(path.join(output,name),target);
    }
    for (const [name,settings] of Object.entries(patches.settings)) {
      if (!fs.existsSync(path.join(dest,name.slice(0,-4)))) continue;
      try { fs.writeFileSync(path.join(dest,name),settings,{flag:'wx'}); }
      catch (err) { if (err.code !== 'EEXIST') throw err; }
    }
  } finally { await fs.promises.rm(work,{recursive:true,force:true,maxRetries:3}); }
}

module.exports = {packs, install};
