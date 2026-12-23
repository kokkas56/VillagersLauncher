const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { app } = require('electron');
const { getJson, downloadFile } = require('./net.cjs');

module.exports = function portableUpdater({ root, newer, send, ready }) {
  const work = path.join(root, 'Updates');
  const failure = path.join(work, 'failed.txt');
  const repo = 'kokkas56/VillagersLauncher';
  const name = 'SpaceLauncher-Portable.zip';
  let pending, checking;
  const warn = () => send('toast', {kind:'error', text:'Portable: не удалось скачать или установить обновление. Проверь соединение и свободное место, затем нажми «Обновления».'});

  async function prepare(asset, version) {
    fs.mkdirSync(work, {recursive:true});
    const archive = path.join(work, 'update.zip');
    const helper = path.join(work, 'PortableUpdate.exe');
    fs.copyFileSync(path.join(process.resourcesPath, 'PortableUpdate.exe'), helper);
    let bytes = 0, last = -1;
    await downloadFile(asset.browser_download_url, archive, {sha256:asset.digest.slice(7), size:asset.size, onBytes(n) {
      bytes += n;
      const percent = Math.min(99, Math.floor(100 * bytes / asset.size));
      if (percent !== last) {
        last = percent;
        send('update-state', {...pending, percent});
      }
    }});
    if (fs.statSync(archive).size !== asset.size) throw Error('Неполный архив Portable');
    // A relaunched Electron process must not inherit a pipe owned by the old instance.
    const marker = path.join(work, 'ready-' + process.pid);
    fs.rmSync(marker, {force:true});
    await new Promise((resolve, reject) => {
      const child = spawn(helper, [String(process.pid), asset.digest.slice(7), version], {
        cwd:work, windowsHide:true, detached:true, stdio:'ignore'
      });
      const timer = setInterval(() => {
        if (!fs.existsSync(marker)) return;
        clearInterval(timer);
        child.unref();
        resolve();
      }, 250);
      function fail(err) {
        clearInterval(timer);
        reject(err);
      }
      child.once('error', fail);
      child.once('exit', () => fail(Error('Не удалось подготовить Portable')));
    });
    pending = {state:'ready', version};
    ready(version);
  }

  async function check() {
    const rel = await getJson('https://api.github.com/repos/' + repo + '/releases/latest', {cache:'no-store'});
    const version = String(rel.tag_name || '').replace(/^v/, '');
    if (!/^\d+\.\d+\.\d+$/.test(version) || !newer(version, app.getVersion()))
      return {state:'latest', version:app.getVersion()};
    const asset = (rel.assets || []).find(a => a.name === name);
    if (!asset || asset.browser_download_url !== 'https://github.com/' + repo + '/releases/download/v' + version + '/' + name ||
        !/^sha256:[a-f0-9]{64}$/.test(asset.digest) || !(asset.size > 0))
      throw Error('Проверенный архив Portable пока недоступен');
    pending = {state:'downloading', portable:true, version, percent:0};
    send('update-state', pending);
    prepare(asset, version).catch(err => {
      console.error(err);
      pending = null;
      send('update-state', null);
      warn();
    });
    return pending;
  }
  function run() {
    if (pending) return Promise.resolve(pending);
    if (!checking) checking = check().finally(() => { checking = null; });
    return checking;
  }
  const auto = () => run().catch(err => console.error(err));
  setTimeout(() => {
    if (fs.existsSync(failure)) {
      warn();
      fs.rename(failure, path.join(work, 'last-error.txt'), err => { if (err) console.error(err); });
    } else auto();
  }, 4000);
  setInterval(auto, 3 * 3600e3);
  return run;
};
