// VillagersLauncher — главный процесс.
const { app, BrowserWindow, ipcMain, shell, dialog, protocol, net, Menu, Tray, nativeImage: NI, powerMonitor, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');

// A parent console (including an older updater) may close before the launcher.
for (const stream of [process.stdout, process.stderr]) {
  stream?.on('error', err => {
    if (err.code !== 'EPIPE') throw err;
  });
}

const portableRoot = require('./portable.cjs');
if (portableRoot) {
  try {
    for (const [key, sub] of Object.entries({userData:'Launcher', sessionData:'Launcher', logs:'Logs', crashDumps:'CrashDumps', temp:'Temp'})) {
      const dir = path.join(portableRoot, sub);
      fs.mkdirSync(dir, {recursive:true});
      fs.accessSync(dir, fs.constants.W_OK);
      app.setPath(key, dir);
    }
  } catch (e) {
    dialog.showErrorBox('SpaceLauncher Portable', 'Распакуй ZIP в папку с правом записи.\n' + e.message);
    process.exit(1);
  }
} else app.setPath('userData',path.join(app.getPath('appData'),'VillagersLauncher'));
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

protocol.registerSchemesAsPrivileged([{ scheme: 'vlimg', privileges: { standard: true, secure: true, supportFetchAPI: true, bypassCSP: true } }]);

const store = require('./store.cjs');
const mc = require('./minecraft.cjs');
const splash = require('./splash.cjs');
const auth = require('./auth.cjs');
const pack = require('./pack.cjs');
const early = require('./early.cjs');
const java = require('./java.cjs');
const extras = require('./extras.cjs');

let win = null;
let quitting = false;
let game = null; // { proc, started }
let friendsApi = null; // electron/friends.cjs: друзья, отряд, связь с игрой
let busy = false;
let busyWhat = null; // publish | play | verify
function setBusy(what) { busy = !!what; busyWhat = what || null; send('busy-state', { busy, what: busyWhat }); }
const DEV = !!process.env.VITE_DEV;

let studioWins = null; // окно «Студия Кокка» (electron/studio-window.cjs)
function send(ch, data) { if (win && !win.isDestroyed()) win.webContents.send(ch, data); if (studioWins) studioWins.forward(ch, data); }
function progress(p) { send('progress', p); }

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 780,
    minWidth: 1080,
    minHeight: 680,
    frame: false,
    show: false,
    backgroundColor: '#120d0a',
    title: 'SpaceLauncher',
    icon: path.join(__dirname, '..', 'dist', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  });
  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => win.show());
  // скрытое окно туннеля не держит лаунчер открытым
  win.on('closed', () => { if (!game && !server.running() && !(studioWins && studioWins.isOpen())) app.quit(); });
  if (DEV) win.loadURL('http://localhost:5173');
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // пока работает свой сервер, крестик сворачивает лаунчер в трей (сервер живёт, пока не выключишь его или компьютер)
  win.on('close', (e) => {
    if (!quitting && server.running()) {
      e.preventDefault();
      win.hide();
      ensureTray();
      if (!trayHinted && tray) { trayHinted = true; try { tray.displayBalloon && tray.displayBalloon({ title: 'Сервер работает', content: 'Лаунчер свернулся в трей. Выйти — правой кнопкой по значку.' }); } catch (_) {} }
    }
  });
  win.on('session-end', () => { server.stop(); }); // Windows выключается — сохраняем мир
  win.on('maximize', () => send('win-state', { maximized: true }));
  win.on('unmaximize', () => send('win-state', { maximized: false }));
}

app.on('second-instance', () => {
  // окно лаунчера могли закрыть, пока игра или сервер ещё работают (лаунчер живёт без окна) — тогда открыть его заново
  try {
    if (!win || win.isDestroyed()) { createWindow(); return; }
    if (win.isMinimized()) win.restore(); win.show(); win.focus();
  } catch (e) { console.error('second-instance', e); try { createWindow(); } catch (_) {} }
});

app.whenReady().then(() => {
  protocol.handle('vlimg', (req) => {
    const u = new URL(req.url);
    const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
    const base = path.join(store.get().gameDir, u.hostname);
    const abs = path.normalize(path.join(base, rel));
    if (!abs.startsWith(path.normalize(base))) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(abs).toString());
  });
  createWindow();
  setupUpdater();
  if (store.get().relayHelp) tunnel(); // ретранслятор включится, как только окно туннеля будет готово
  // автор: ранние выпуски, чья дата наступила, открываются для всех сами
  setTimeout(async () => {
    if (busy || store.get().local || store.get().sky || !store.get().authorMode || !store.getSecret('githubToken')) return;
    try {
      await pack.checkToken(store.getSecret('githubToken'));
      setBusy('publish');
      const opened = await pack.openDue(progress);
      if (opened.length) send('toast', { text: 'Открыты для всех: ' + opened.join(', '), kind: 'ok' });
    } catch (e) { console.error('openDue', e); } finally { setBusy(null); progress(null); }
  }, 20000);
});

app.on('window-all-closed', () => { if (!game && !server.running()) app.quit(); });

// ---------------- обёртка IPC ----------------
function handle(ch, fn) {
  ipcMain.handle(ch, async (_e, ...args) => {
    try {
      const owner=/^(pack:(publish|closeToEarly|setNews|makeLatest|deleteRelease|hideRelease|renameRelease)|early:(setConfig|newMaster|importMaster|friendCode|monthCode|versionCode|open|freeAt|delete|author|authorReleases)|catalog:(save|remove))$/;
      const prior=store.profiles;
      if(owner.test(ch)){
        const token=store.getSecret('githubToken');
        if(store.get().local||!store.get().authorMode||!token)throw Error('Только для автора');
        await pack.checkToken(token);
        if(prior!==store.profiles)throw Error('Сборка изменилась');
      }
      return { ok: true, data: await store.scope(()=>fn(...args)) };
    } catch (e) {
      console.error(ch, e);
      return { ok: false, error: e.message || String(e), relogin: !!e.relogin, needTotp: !!e.needTotp };
    }
  });
}

// «Студия» автора: сцены, сборка, живая связь с игрой
// Студия — только у автора: режим автора + сохранённый токен GitHub (без них любой вызов studio:* отклоняется)
const authorOnly = (name, fn) => handle(name, (...a) => {
  if (!store.get().authorMode || !store.getSecret('githubToken')) throw new Error('Студия только для автора сборки');
  return fn(...a);
});
const studioApi = require('./studio.cjs')({ handle: authorOnly, send, store, getGame: () => game });
require('./studio-cine.cjs').setup({ handle: authorOnly, store }); // запекание сцен и видео (фаза 6, трек A)
require('./studio-ai.cjs')({ handle: authorOnly, store }); // «Жители»: файлы ИИ жителей в проекте и их сборка (фаза 6, трек B)
require('./studio-anim.cjs')({ handle: authorOnly, store }); // «Анимации»: анимации проекта и их сборка в config/skinkokk/anims
// отдельное окно «Студия Кокка» и встраивание окна игры в него
studioWins = require('./studio-window.cjs')({
  handle: authorOnly, store, dev: DEV, getGame: () => game, linkInfo: () => studioApi.info(), mainWindow: () => win, holdLink: (on) => studioApi.hold('studio-window', on),
  log: (l) => console.log('[studio] ' + l)
});

// окно: кнопки заголовка работают для того окна, из которого нажаты (лаунчер или окна Студии)
const senderWin = (e) => { const w = BrowserWindow.fromWebContents(e.sender); return w && !w.isDestroyed() ? w : null; };
ipcMain.on('win:minimize', (e) => { const w = senderWin(e); if (w) w.minimize(); });
ipcMain.on('win:maximize', (e) => { const w = senderWin(e); if (w) (w.isMaximized() ? w.unmaximize() : w.maximize()); });
ipcMain.on('win:close', (e) => { const w = senderWin(e); if (w) w.close(); });

handle('sys:info', () => ({
  version: app.getVersion(),
  totalMb: store.totalMb,
  dataDir: store.DATA_DIR,
  platform: process.platform,
  defaults: store.DEFAULTS
}));
handle('settings:profiles',()=>store.profiles.list());
handle('settings:switch', async ({id,custom,author}={}) => {
  if(author){if(!store.get().authorMode||custom||!['forge','neo'].includes(id))throw Error('Только автор');if(!store.getSecret('githubToken'))throw Error('Нужен токен автора')}
  dirBusyCheck();
  let dir;
  if(custom){
    const pick=await dialog.showOpenDialog(win,{title:'Своя сборка — папка с mods',properties:['openDirectory','createDirectory']});
    if(pick.canceled)return false;
    dir=pick.filePaths[0];
  } else if (portableRoot && !store.get().authorMode && store.profiles.needsFolder(id)) {
    dir = path.join(portableRoot, 'NotYourSpace');
    fs.mkdirSync(dir, {recursive:true});
  } else if(store.profiles.needsFolder(id)) {
    const answer=await dialog.showMessageBox(win,{type:'info',title:'Новая сборка',message:'NotYourSpace  ·  Forge 1.20.1',
      detail:'Выбери пустую папку вне Villagers. Старые миры и настройки останутся на месте. Сохранённый код друга подхватится автоматически. Новый код можно ввести в настройках сборки.'+(store.get().authorMode?' Для авторской сборки можно выбрать готовую папку game с NotYourSpace.':''),
      buttons:['Выбрать папку','Отмена'],cancelId:1});
    if(answer.response!==0) return false;
    const pick=await dialog.showOpenDialog(win,{title:'NotYourSpace 1.20.1 — новая пустая папка',properties:['openDirectory','createDirectory']});
    if(pick.canceled) return false;
    dir=pick.filePaths[0];
  }
  dirBusyCheck();
  store.profiles.select(store.get(),dir,id,custom);
  const next=store.activate();
  early.reset();
  return next;
});
handle('settings:get', () => store.get());
handle('settings:set', async (patch) => {
  if(patch?.authorMode&&!store.get().authorMode) {const token=store.getSecret('githubToken');if(!token||store.get().local)throw Error('Только автор');await pack.checkToken(token)}
  const before = store.get();
  // игрок сам снова включил/выключил полный экран — забываем прошлый вылет
  if (patch && 'fullscreen' in patch && patch.fullscreen !== before.fullscreen) patch = { ...patch, fullscreenCrashed: false };
  const after = store.set(patch || {});
  // ретранслятор перезапускается при смене своих настроек (и сетевых, которыми пользуется)
  if (RELAY_KEYS.some((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])) && (before.relayHelp || after.relayHelp)) relaySync().catch(() => {});
  return after;
});

// аккаунты
handle('accounts:list', () => ({ accounts: auth.publicAccounts(), selected: store.get().selectedAccount }));
handle('accounts:loginEly', ({ login, password, totp }) => auth.loginEly(login, password, totp));
handle('accounts:loginElyBrowser', async () => {
  const acc = await auth.loginElyBrowser((url) => shell.openExternal(url));
  if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  return acc;
});
handle('accounts:cancelBrowser', () => auth.cancelBrowserLogin());
handle('accounts:browserReady', () => auth.browserLoginReady());
handle('accounts:addOffline', (name) => auth.addOffline(name));
handle('accounts:remove', (id) => auth.remove(id));
handle('accounts:select', (id) => auth.select(id));

// скины
handle('skin:ely', (name) => auth.elySkin(name));
handle('skin:elyCape', (name) => auth.elyCape(name));
handle('skin:current', () => extras.currentSkin(store.get().gameDir));
handle('skin:apply', (data) => { const r = extras.applySkin(store.get().gameDir, data); if (friendsApi) friendsApi.onSkinChanged(); return r; });
handle('skin:clear', () => { const r = extras.clearSkin(store.get().gameDir); if (friendsApi) friendsApi.onSkinChanged(); return r; });
handle('wardrobe:list', () => extras.listWardrobe(store.get().gameDir));
// «Персонаж» (мод SkinKokk): уши, хвост, причёска, одежда, телосложение — по аккаунту, файл skinkokk/character.json
const characters = require('./character.cjs')({ handle, store, nickKey, onChanged: () => { if (friendsApi) friendsApi.onSkinChanged(); } });
handle('wardrobe:capes', () => extras.listCapes(store.get().gameDir));
handle('wardrobe:saveCape', (data) => extras.saveCape(store.get().gameDir, data));
handle('wardrobe:removeCape', (id) => extras.removeCape(store.get().gameDir, id));
handle('wardrobe:wearCape', (cape) => { const r = extras.applyCape(store.get().gameDir, cape || null); if (friendsApi) friendsApi.onSkinChanged(); return r; });
handle('wardrobe:save', (data) => extras.saveToWardrobe(store.get().gameDir, data));
handle('wardrobe:remove', (id) => extras.removeFromWardrobe(store.get().gameDir, id));
handle('editor:list', (kind) => extras.editorList(kind));
handle('editor:save', (kind, id, data) => extras.editorSave(kind, id, data));
handle('editor:remove', (kind, id) => extras.editorRemove(kind, id));
handle('ely:open', (url) => {
  const w = new BrowserWindow({
    width: 1200, height: 820, parent: win, title: 'Ely.by', backgroundColor: '#1b1b1b', autoHideMenuBar: true,
    webPreferences: { partition: 'persist:ely', contextIsolation: true, sandbox: true }
  });
  w.loadURL(url && /^https:\/\/([a-z0-9-]+\.)?ely\.by\//.test(url) ? url : 'https://ely.by/skins');
  w.webContents.setWindowOpenHandler(({ url: u }) => { w.loadURL(u); return { action: 'deny' }; });
  return new Promise((resolve) => w.on('closed', () => resolve(true)));
});

// сборка
handle('pack:info', async () => {
  const s = store.get();
  if(s.local)return {state:{},latest:null,dir:dirStatus(),local:true};
  const state = pack.readState(s.gameDir);
  if(s.sky&&!s.authorMode&&store.getSecret('team-access')){
    try{await teamRemote.access();}catch{} // Ordinary player access remains independent.
  }
  let latest = null;
  let error = null;
  try { latest = await pack.chosenManifest(); } catch (e) { error = e.message; }
  let earlyState = null;
  try { earlyState = await early.status(); } catch (_) {}
  if (latest) { try { latest.changelog = pack.applyNews(latest.changelog, await pack.readNews()); } catch (_) {} }
  return {
    state,
    latest: latest ? { version: latest.version, tag: latest.tag, date: latest.date, changelog: latest.changelog, minecraft: latest.minecraft, loader: latest.loader, files: latest.files.length, size: latest.files.reduce((a, f) => a + f.size, 0), servers: latest.servers || [], optional: latest.files.filter((f) => f.optional).map((f) => f.path) } : null,
    authorHome: pack.isAuthorHome(s.gameDir),
    dir: dirStatus(),
    early: earlyState,
    latestEarly: !!(latest && latest.early),
    error
  };
});
// ранний доступ (зашифрованные выпуски на GitHub, коды)
handle('early:status', async () => { early.reset(); return early.status(); });
handle('early:releases', () => early.releases());
handle('early:config', () => early.config(true));
handle('early:setConfig', (patch) => early.setConfig(patch));
handle('pack:closeToEarly', async (tag) => { try { return await pack.closeToEarly(tag, progress); } finally { progress(null); } });
handle('early:redeem', (code) => early.redeem(code));
handle('early:author', async () => {
  const m = early.masterNow();
  return { hasMaster: !!m, masterId: m ? m.id : null, masters: early.masters().map((x) => ({ id: x.id, created: x.created })) };
});
handle('early:newMaster', () => early.newMaster());
handle('early:importMaster', (code) => early.importMaster(code));
handle('early:friendCode', () => early.friendCode());
handle('early:monthCode', (ym) => early.monthCode(ym));
handle('early:versionCode', (tag) => early.versionCode(tag));
handle('early:authorReleases', () => pack.authorEarlyReleases());
handle('early:open', async (tag) => {
  if (busy) throw new Error('Лаунчер сейчас занят — подожди');
  setBusy('publish');
  try { return await pack.openEarly(tag, progress); } finally { setBusy(null); progress(null); }
});
handle('early:freeAt', ({ tag, freeAt }) => pack.setEarlyFreeAt(tag, freeAt));
handle('early:delete', (tag) => pack.deleteEarly(tag));
handle('pack:releases', () => pack.listReleases());
handle('pack:changes', async () => {
  try { return await pack.localChanges((p) => send('scan-progress', p)); } finally { send('scan-progress', null); }
});
handle('pack:publish', async (data) => {
  const s=store.get();
  if(data.target!==store.profiles.current||data.source!==s.authorSourceDir||s.local)throw Error('Профиль изменился. Обнови список файлов.');
  const confirm=await dialog.showMessageBox(win,{type:'question',title:'SpaceLauncher',message:'Выпустить обновление для '+(s.sky?'NotYourSpace · Forge 1.20.1':'MineVillagers · NeoForge 1.21.1')+'?',
    detail:[data.title,s.authorSourceDir,s.packRepo,s.sky?'Закрытый архив — kokkas56/NotYourSpace-pack. Публично доступны только зашифрованные части и описание.':''].filter(Boolean).join('\n'),buttons:['Выпустить','Отмена'],defaultId:1,cancelId:1});
  if(confirm.response!==0)throw Error('Публикация отменена');
  if(store.get().authorSourceDir!==data.source)throw Error('Изменилась папка сборки');
  if (busy) throw new Error(busyWhat === 'play' ? 'Игра запускается — подожди' : 'Лаунчер уже чем-то занят');
  if (game) throw new Error('Сначала закрой игру: пока она открыта, файлы сборки заняты');
  setBusy('publish');
  try {
    const result=await pack.publish(data, progress);
    if(s.sky&&result.version){
      try{result.teamCount=await teamRemote.distribute(result.version);}
      catch(e){result.newsWarn='Сборка выпущена. Повтори отправку в «Команда → Участники». '+e.message;}
    }
    return result;
  } finally { setBusy(null); progress(null); }
});
handle('pack:news', () => pack.authorNews());
handle('pack:setNews', (d) => pack.setNews(d));
handle('pack:makeLatest', (id) => pack.makeLatest(id));
handle('pack:deleteRelease', (id) => pack.deleteRelease(id));
handle('pack:hideRelease', ({ id, hidden }) => pack.hideRelease(id, hidden));
handle('pack:renameRelease', ({ id, name, body }) => pack.renameRelease(id, name, body));
handle('pack:setToken', async (token) => {
  if (!token) { store.setSecret('githubToken', null); return { ok: true }; }
  const r = await pack.checkToken(token);
  store.setSecret('githubToken', token);
  return r;
});
handle('pack:hasToken', () => !!store.getSecret('githubToken'));

// java
handle('java:detect', () => java.detect());
handle('java:probe', (p) => java.probe(p));
handle('java:install', async (major) => {
  try { return await java.installJava(major || 21, progress); } finally { progress(null); }
});

// моды
handle('mods:list', () => extras.listMods(store.get().gameDir));
handle('mods:toggle', ({ path: rel, enabled }) => {
  const gameDir = store.get().gameDir;
  const abs = path.join(gameDir, rel);
  if (!abs.startsWith(path.join(gameDir, 'mods'))) throw new Error('bad path');
  if (enabled && fs.existsSync(abs + '.disabled')) fs.renameSync(abs + '.disabled', abs);
  if (!enabled && fs.existsSync(abs)) fs.renameSync(abs, abs + '.disabled');
  const set = new Set(store.get().disabledOptional || []);
  if (enabled) set.delete(rel); else set.add(rel);
  store.set({ disabledOptional: [...set] });
  return true;
});

// миры и скриншоты
handle('worlds:list', () => extras.listWorlds(store.get().gameDir));
handle('worlds:backup', (name) => extras.backupWorld(store.get().gameDir, name));
handle('worlds:backups', () => extras.listBackups(store.get().gameDir));
handle('worlds:restore', (file) => extras.restoreBackup(store.get().gameDir, file));
handle('shots:list', () => extras.listScreenshots(store.get().gameDir));
handle('shots:delete', (file) => {
  const abs = path.join(store.get().gameDir, 'screenshots', path.basename(file));
  return shell.trashItem(abs);
});
handle('shots:copy', (file) => {
  const { clipboard, nativeImage } = require('electron');
  clipboard.writeImage(nativeImage.createFromPath(path.join(store.get().gameDir, 'screenshots', path.basename(file))));
  return true;
});
handle('servers:ping', (address) => extras.pingServer(address));

// оболочка
handle('shell:open', (url) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); });
handle('shell:openPath', (sub) => {
  const base = sub === '@data' ? store.DATA_DIR : path.join(store.get().gameDir, sub || '');
  fs.mkdirSync(base, { recursive: true });
  return shell.openPath(base);
});
handle('dialog:pickFolder', async (def) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: def });
  return r.canceled ? null : r.filePaths[0];
});
handle('dialog:pickJava', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: process.platform === 'win32' ? [{ name: 'Java', extensions: ['exe'] }] : [] });
  return r.canceled ? null : r.filePaths[0];
});
handle('dialog:openPng', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'PNG', extensions: ['png'] }] });
  if (r.canceled) return null;
  return 'data:image/png;base64,' + fs.readFileSync(r.filePaths[0]).toString('base64');
});
handle('dialog:savePng', async ({ dataUrl, name }) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: (name || 'skin') + '.png', filters: [{ name: 'PNG', extensions: ['png'] }] });
  if (r.canceled) return null;
  fs.writeFileSync(r.filePath, Buffer.from(dataUrl.split(',')[1], 'base64'));
  return r.filePath;
});

// ---------------- мини-игры: общая таблица рекордов ----------------
let scoresWin = null;
let scoresReady = null;
let scoresBoard = {};
const PRESENCE_BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt', 'wss://test.mosquitto.org:8081/mqtt', 'wss://mqtt.eclipseprojects.io:443/mqtt'];
function scoresWorker() {
  if (scoresWin && !scoresWin.isDestroyed()) return scoresReady;
  // backgroundThrottling: false — окно скрытое, и без этого Chromium «усыпляет» его таймеры (пинг сервера раз в минуту и реже):
  // соединение с серверами-посредниками рвалось, живые статусы друзей не доходили, приходили только старые копии
  scoresWin = new BrowserWindow({ show: false, width: 200, height: 100, skipTaskbar: true, webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false, backgroundThrottling: false } });
  scoresReady = new Promise((resolve) => ipcMain.once('scores-ready', () => resolve(scoresWin)));
  scoresWin.loadFile(path.join(__dirname, 'scores', 'worker.html'));
  scoresWin.on('closed', () => { scoresWin = null; });
  // друзья/рекорды: свои серверы + встроенный список (у кого tunnelBrokers сохранён старым — тоже получат новые)
  const brokers = [...new Set([...(store.get().tunnelBrokers || []), ...PRESENCE_BROKERS])];
  scoresReady.then((w) => w.webContents.send('scores-cmd', { cmd: 'start', opts: { brokers } }));
  return scoresReady;
}
ipcMain.on('scores-board', (e, b) => { if (scoresWin && e.sender === scoresWin.webContents) { scoresBoard = b || {}; send('scores', scoresBoard); } });
handle('games:board', async () => { scoresWorker(); return scoresBoard; });
async function submitBoard(game, score) {
  const s = store.get();
  const acc = currentAcc();
  if (!(score > 0) || s.gameShareScores === false || !acc) return;
  const p = profile();
  const w = await scoresWorker();
  w.webContents.send('scores-cmd', { cmd: 'submit', opts: { game, score, nick: acc.name, badge: p.equip.badge || null, title: p.equip.title || null } });
}
// мастерство: опыт копится навсегда, уровень видно у ника и в таблице мастеров
const levelOf = (xp) => Math.floor(Math.sqrt(Math.max(0, xp) / 120));
handle('games:xp', async ({ game, amount }) => {
  const add = Math.max(0, Math.min(5000, Number(amount) || 0));
  if (!add) return null;
  const p = profile();
  const before = levelOf(p.mastery[game] || 0);
  p.mastery[game] = Math.round((p.mastery[game] || 0) + add);
  const after = levelOf(p.mastery[game]);
  setProfile(p);
  if (after > before) submitBoard('ms_' + game, after).catch(() => {});
  return { xp: p.mastery[game], level: after, up: after > before };
});
handle('games:submit', async ({ game, score, week }) => {
  if (week) { const prev = (store.get().weekBest || {}); if (!(prev[week] >= score)) { store.set({ weekBest: { [week]: score } }); submitBoard('wk_' + week, score).catch(() => {}); } }
  const s = store.get();
  const best = { ...(s.gameBest || {}) };
  const isBest = !(best[game] >= score);
  if (isBest) { best[game] = score; store.set({ gameBest: best }); }
  const acc = currentAcc();
  if (isBest && score > 0 && s.gameShareScores !== false && acc) {
    const p = profile();
    const w = await scoresWorker();
    w.webContents.send('scores-cmd', { cmd: 'submit', opts: { game, score, nick: acc.name, badge: p.equip.badge || null, title: p.equip.title || null } });
  }
  return { best: best[game] || 0, isBest };
});

// ---------------- мини-игры: прогресс и награды (привязаны к нику, синхронизируются через брокер) ----------------
function currentAcc() { const s = store.get(); return auth.publicAccounts().find((a) => a.id === s.selectedAccount) || null; }
function nickKey() { const a = currentAcc(); return a ? String(a.name).toLowerCase() : '_local'; }
function profile() {
  const all = store.get().gameProfiles || {};
  const p = all[nickKey()] || {};
  return { games: p.games || {}, rewards: p.rewards || {}, equip: p.equip || {}, equipT: p.equipT || 0, mastery: p.mastery || {}, stats: p.stats || {} };
}
// награды с условием (cosmetics.js: мастерство, события, игра с друзьями) выдаются сами, как только условие выполнено
const cosmetics = require('./cosmetics.cjs');
function grantEarned(p) {
  const ids = cosmetics.newlyEarned(p);
  for (const id of ids) {
    p.rewards[id] = Date.now();
    const r = cosmetics.rewardById(id);
    if (r) send('toast', { text: 'Награда: ' + r.name + ' — надень во вкладке «Награды»', kind: 'ok' });
  }
  return ids.length > 0;
}
function setProfile(p) {
  grantEarned(p);
  const all = { ...(store.get().gameProfiles || {}) };
  all[nickKey()] = p;
  store.set({ gameProfiles: all });
  send('profile', p);
  syncProfile();
  if (friendsApi) friendsApi.onProfileChanged();
}
let syncTimer = null;
function syncProfile() {
  const acc = currentAcc();
  if (!acc) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(async () => {
    const p = profile();
    const w = await scoresWorker();
    w.webContents.send('scores-cmd', { cmd: 'saveProgress', opts: { nick: acc.name, doc: { v: 1, t: Date.now(), ...p } } });
  }, 4000);
}
let watchedNick = null;
async function watchProfile() {
  const acc = currentAcc();
  if (!acc || watchedNick === acc.name.toLowerCase()) return;
  watchedNick = acc.name.toLowerCase();
  const w = await scoresWorker();
  w.webContents.send('scores-cmd', { cmd: 'watch', opts: { nick: acc.name } });
}
ipcMain.on('progress-remote', (e, { key, doc }) => {
  if (!scoresWin || e.sender !== scoresWin.webContents || !doc || typeof doc !== 'object') return;
  const acc = currentAcc();
  if (!acc || key !== String(acc.name).toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 24)) return;
  const p = profile();
  let changed = false; let localNewer = false;
  for (const [g, v] of Object.entries(doc.games || {})) {
    if (!v || typeof v !== 'object' || typeof v.t !== 'number') continue;
    if (!p.games[g] || v.t > p.games[g].t) { p.games[g] = v; changed = true; }
  }
  for (const [g, v] of Object.entries(p.games)) if (!doc.games || !doc.games[g] || doc.games[g].t < v.t) localNewer = true;
  for (const [id, t] of Object.entries(doc.rewards || {})) if (!p.rewards[id]) { p.rewards[id] = t; changed = true; }
  for (const id of Object.keys(p.rewards)) if (!doc.rewards || !doc.rewards[id]) localNewer = true;
  for (const [g, x] of Object.entries(doc.mastery || {})) { const v = Number(x) || 0; if (v > (p.mastery[g] || 0)) { p.mastery[g] = v; changed = true; } }
  for (const [g, x] of Object.entries(p.mastery)) if (x > ((doc.mastery || {})[g] || 0)) localNewer = true;
  for (const [k, x] of Object.entries(doc.stats || {})) { const v = Number(x) || 0; if (v > (Number(p.stats[k]) || 0)) { p.stats[k] = v; changed = true; } }
  for (const [k, x] of Object.entries(p.stats)) if ((Number(x) || 0) > (Number((doc.stats || {})[k]) || 0)) localNewer = true;
  if ((doc.equipT || 0) > p.equipT && doc.equip) { p.equip = doc.equip; p.equipT = doc.equipT; changed = true; }
  else if (p.equipT > (doc.equipT || 0)) localNewer = true;
  if (changed) { const all = { ...(store.get().gameProfiles || {}) }; all[nickKey()] = p; store.set({ gameProfiles: all }); send('profile', p); }
  if (localNewer) syncProfile();
});
handle('games:profile', async () => {
  watchProfile().catch(() => {});
  const p = profile();
  if (cosmetics.newlyEarned(p).length) setProfile(p); // открылось по условию, пока лаунчер был закрыт
  return profile();
});
handle('games:save', async ({ game, data }) => {
  const p = profile();
  p.games[game] = { t: Date.now(), d: data };
  setProfile(p);
  return true;
});
handle('games:reward', async (id) => {
  const p = profile();
  if (p.rewards[id]) return false;
  p.rewards[id] = Date.now();
  setProfile(p);
  return true;
});
// автор: забрать все награды разом (для проверки), прогресс в играх при этом не меняется
handle('games:grantAll', async (ids) => {
  if (!store.get().authorMode || !store.getSecret('githubToken')) throw new Error('Только для автора сборки');
  const p = profile();
  for (const id of ids || []) if (!p.rewards[id]) p.rewards[id] = Date.now();
  setProfile(p);
  return true;
});
handle('games:equip', async ({ kind, value, cape }) => {
  const p = profile();
  p.equip = { ...p.equip, [kind]: value || null };
  p.equipT = Date.now();
  if (kind === 'cape') extras.applyCape(store.get().gameDir, value ? cape : null);
  setProfile(p);
  return p;
});

// ---------------- игра с друзьями: свой туннель ----------------
let tunnelWin = null;
let tunnelReady = null;
let tunnelState = { active: false };
function tunnel() {
  if (tunnelWin && !tunnelWin.isDestroyed()) return tunnelReady;
  tunnelWin = new BrowserWindow({
    show: false, width: 400, height: 300, skipTaskbar: true,
    webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false, backgroundThrottling: false }
  });
  tunnelReady = new Promise((resolve) => ipcMain.once('tunnel-ready', () => resolve(tunnelWin)));
  // ретранслятор для друзей живёт в том же окне — включаем его сразу, как окно готово (и после пересоздания окна)
  tunnelReady.then((w) => { const o = relayOpts(); if (o.on && w && !w.isDestroyed()) w.webContents.send('tunnel-cmd', { cmd: 'relay', opts: o }); });
  tunnelWin.loadFile(path.join(__dirname, 'tunnel', 'worker.html'));
  tunnelWin.on('closed', () => { tunnelWin = null; tunnelState = { active: false }; send('tunnel-state', tunnelState); });
  return tunnelReady;
}
ipcMain.on('tunnel-state', (e, st) => { if (tunnelWin && e.sender === tunnelWin.webContents) { tunnelState = st; send('tunnel-state', st); if (friendsApi) friendsApi.onTunnelState(st); } });
function iceServers(s) {
  const stun = [...new Set([...(s.stunServers || []), ...store.DEFAULTS.stunServers])]; // новые серверы из обновлений лаунчера тоже
  return [{ urls: stun }, ...((s.turnServers || []).filter((t) => t && t.urls))];
}
function tunnelOpts(data) {
  const s = store.get();
  const acc = auth.publicAccounts().find((a) => a.id === s.selectedAccount);
  const ice = iceServers(s);
  return {
    name: String(data.name || '').trim(), password: String(data.password || ''), mode: data.mode === 'server' ? 'server' : 'world',
    nick: acc ? acc.name : 'Игрок', brokers: s.tunnelBrokers, iceServers: ice, gameDir: s.gameDir,
    serverPort: s.serverPort || 25565, localPort: s.tunnelLocalPort || 25565
  };
}
async function tunnelCmd(cmd, opts) { const w = await tunnel(); w.webContents.send('tunnel-cmd', { cmd, opts }); return true; }
// «Помогать друзьям соединяться»: этот лаунчер — ретранслятор для чужих пар, которые не пробились напрямую.
// Работает и без своей комнаты; трафик зашифрован, ретранслятор не знает ни комнат, ни паролей.
function relayOpts() {
  const s = store.get();
  return { on: !!s.relayHelp, brokers: s.tunnelBrokers, iceServers: iceServers(s), maxKbps: Math.max(64, Number(s.relayMaxKbps) || 4000) };
}
const RELAY_KEYS = ['relayHelp', 'relayMaxKbps', 'tunnelBrokers', 'stunServers', 'turnServers'];
function relaySync() {
  const o = relayOpts();
  if (!o.on && !tunnelWin) return Promise.resolve(true); // выключен и окна нет — нечего выключать
  return tunnelCmd('relay', o);
}
handle('net:state', () => tunnelState);
// сохранённые комнаты: выключить — комната остаётся в списке; удалить — пропадает (пароль хранится зашифрованным)
function roomKey(role, name) { return role + ':' + String(name).trim().toLowerCase(); }
function saveRoom(role, o) {
  const id = roomKey(role, o.name);
  store.setSecret('room:' + id, o.password);
  const rooms = (store.get().rooms || []).filter((r) => r.id !== id);
  rooms.unshift({ id, role, name: o.name, mode: o.mode, lastUsed: Date.now() });
  store.set({ rooms, roomName: o.name, activeRoom: id });
}
handle('net:host', (data) => {
  const o = tunnelOpts(data);
  if (o.name.length < 3) throw new Error('Имя комнаты — хотя бы 3 символа');
  if (o.password.length < 4) throw new Error('Пароль — хотя бы 4 символа');
  saveRoom('host', o);
  return tunnelCmd('host', o);
});
handle('net:join', (data) => {
  const o = tunnelOpts(data);
  if (!o.name || !o.password) throw new Error('Введи имя комнаты и пароль');
  saveRoom('guest', o);
  return tunnelCmd('join', o);
});
handle('net:rooms', () => ({ rooms: store.get().rooms || [], active: tunnelState.active ? store.get().activeRoom : null }));
handle('net:start', (id) => {
  const r = (store.get().rooms || []).find((x) => x.id === id);
  if (!r) throw new Error('Комната не найдена');
  const password = store.getSecret('room:' + id);
  if (!password) throw new Error('Пароль комнаты потерялся — удали её и создай заново');
  const o = tunnelOpts({ name: r.name, password, mode: r.mode });
  saveRoom(r.role, o);
  return tunnelCmd(r.role === 'host' ? 'host' : 'join', o);
});
handle('net:removeRoom', async (id) => {
  if (store.get().activeRoom === id && tunnelState.active && tunnelWin) await tunnelCmd('leave');
  store.setSecret('room:' + id, null);
  store.set({ rooms: (store.get().rooms || []).filter((r) => r.id !== id), activeRoom: store.get().activeRoom === id ? null : store.get().activeRoom });
  return true;
});
handle('net:roomPassword', (id) => store.getSecret('room:' + id) || '');
// изменить комнату: имя, пароль, режим (включённая — перезапускается с новыми)
handle('net:updateRoom', async ({ id, name, password, mode }) => {
  const rooms = store.get().rooms || [];
  const r = rooms.find((x) => x.id === id);
  if (!r) throw new Error('Комната не найдена');
  const newName = String(name || r.name).trim();
  const newPass = password != null && password !== '' ? String(password) : store.getSecret('room:' + id);
  if (newName.length < 3) throw new Error('Имя комнаты — хотя бы 3 символа');
  if (!newPass || newPass.length < 4) throw new Error('Пароль — хотя бы 4 символа');
  const wasActive = store.get().activeRoom === id && tunnelState.active;
  const newId = roomKey(r.role, newName);
  store.setSecret('room:' + id, null);
  store.setSecret('room:' + newId, newPass);
  const next = rooms.filter((x) => x.id !== id && x.id !== newId);
  next.unshift({ ...r, id: newId, name: newName, mode: mode || r.mode, lastUsed: Date.now() });
  store.set({ rooms: next, activeRoom: wasActive ? newId : store.get().activeRoom === id ? null : store.get().activeRoom });
  if (wasActive) {
    const o = tunnelOpts({ name: newName, password: newPass, mode: mode || r.mode });
    await tunnelCmd(r.role === 'host' ? 'host' : 'join', o);
  }
  return { id: newId, restarted: wasActive };
});
handle('net:leave', () => { store.set({ activeRoom: null }); return tunnelWin ? tunnelCmd('leave') : true; });

// ---------------- сервер сборки ----------------
const server = require('./server.cjs');
const hosting = require('./hosting.cjs');
const publicJoin = require('./publicJoin.cjs').create({
  store, server, shell, encrypted: () => require('electron').safeStorage.isEncryptionAvailable(),
  notify: request => {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('public-request', request);
    win.flashFrame(!!request);
    if (request && !win.isVisible()) win.showInactive();
    if (request && !win.isFocused() && Notification.isSupported()) {
      const note = new Notification({title:'Запрос на вход', body:request.name + ' хочет войти. Подтверди в SpaceLauncher.'});
      note.on('click', () => { if (win && !win.isDestroyed()) { win.show(); win.focus(); } });
      note.show();
      setTimeout(() => note.close(), 20000).unref();
    }
  }
});
handle('hosting:publicStatus', publicJoin.status);
handle('hosting:publicImport', async input => {
  if(input?.file===true){
    const secret=await require('./playitImport.cjs').pickFile(dialog,win);
    if(!secret)return null;
    return publicJoin.importAgent({...input,secret});
  }
  return publicJoin.importAgent(input);
});
handle('hosting:publicLaunch',publicJoin.startAgent);
handle('hosting:publicUnlink',publicJoin.forgetAgent);
handle('hosting:publicAgents',()=>shell.openExternal('https://playit.gg/account/agents'));
handle('hosting:publicAddress', publicJoin.useAddress);
handle('hosting:publicStart', publicJoin.start);
handle('hosting:publicRelink', publicJoin.relink);
handle('hosting:publicRemember', publicJoin.remember);
handle('hosting:publicStop', () => publicJoin.stop());
handle('hosting:publicForget', publicJoin.forget);
handle('hosting:publicOpen', publicJoin.open);
handle('hosting:publicDecide', publicJoin.decide);
app.on('before-quit', () => publicJoin.stop());
server.init((ch, data) => { if(ch==='server-state') publicJoin.serverState(data.state); send(ch, data); if (ch === 'server-state') { onServerState(data); if (friendsApi) friendsApi.onServerState(data); } });

// ---------- свой сервер: туннель + «в сети» для каталога + трей ----------
let tray = null;
let trayHinted = false;
let presenceTimer = null;
function trayMenu() {
  const p = hosting.profile();
  const st = server.state();
  return Menu.buildFromTemplate([
    { label: 'Открыть лаунчер', click: () => { if (win) { win.show(); win.focus(); } } },
    { type: 'separator' },
    { label: `${p.name}: ${st === 'running' ? 'работает, игроков ' + server.playerList().length : st}`, enabled: false },
    { label: 'Остановить сервер', enabled: server.running(), click: () => server.stop() },
    { type: 'separator' },
    { label: 'Выход (сервер сохранится и закроется)', click: () => app.quit() }
  ]);
}
function ensureTray() {
  if (tray) { tray.setContextMenu(trayMenu()); return; }
  try {
    const img = NI.createFromPath(path.join(__dirname, '..', 'dist', 'icon.png')).resize({ width: 16, height: 16 });
    tray = new Tray(img);
    tray.setToolTip('SpaceLauncher — сервер');
    tray.on('click', () => { if (win) { win.show(); win.focus(); } });
    tray.setContextMenu(trayMenu());
  } catch (_) { tray = null; }
}
function presenceInfo(online) {
  const p = hosting.profile();
  return online ? { online: true, name: p.name, players: server.playerList().length, max: server.maxPlayers() || p.maxPlayers, at: Date.now() } : { online: false, at: Date.now() };
}
async function publishPresence(online) {
  try { const w = await scoresWorker(); w.webContents.send('scores-cmd', { cmd: 'srvPresence', opts: { id: hosting.profile().id, info: presenceInfo(online) } }); } catch (_) {}
}
function onServerState(d) {
  if (tray) tray.setContextMenu(trayMenu());
  if (d.state === 'running' && !presenceTimer) {
    // комната туннеля: друзья по ключу заходят прямо на сервер
    const p = hosting.profile();
    const o = tunnelOpts({ name: p.room, password: hosting.hostTunnelPassword(), mode: 'server' });
    store.set({ hostingActive: true });
    tunnelCmd('host', o).catch(() => {});
    publishPresence(true);
    presenceTimer = setInterval(() => publishPresence(true), 30000);
    ensureTray();
  } else if (d.state === 'running') publishPresence(true);
  if (d.state === 'stopped' && (presenceTimer || store.get().hostingActive)) {
    clearInterval(presenceTimer); presenceTimer = null;
    store.set({ hostingActive: false });
    publishPresence(false);
    if (tunnelWin && tunnelState.active && tunnelState.role === 'host' && tunnelState.mode === 'server') tunnelCmd('leave').catch(() => {});
    if (tray && win && win.isVisible()) { tray.destroy(); tray = null; }
    if (win && !win.isVisible()) { tray && tray.destroy(); tray = null; app.quit(); } // сервер закрыли из трея — выходим
  }
}
handle('hosting:get', () => ({ ...hosting.profile(), key: hosting.keyOf(), worlds: hosting.worlds(), radminNow: hosting.radmin(), game: hosting.game() }));
// настройки игры на сервере: сохраняем; если сервер работает — что можно, применяем командами сразу
handle('hosting:game', (patch) => {
  const r = hosting.updateGame(patch || {}, server.running());
  for (const c of r.commands) server.command(c);
  return r;
});
handle('hosting:update', async (patch) => {
  const pwBefore = hosting.hostTunnelPassword();
  hosting.update(patch || {});
  if (server.running()) {
    publishPresence(true);
    // пароль сменили на ходу — комната туннеля переоткрывается с новым (иначе он заработал бы только после перезапуска)
    if (hosting.hostTunnelPassword() !== pwBefore) { const p = hosting.profile(); await tunnelCmd('host', tunnelOpts({ name: p.room, password: hosting.hostTunnelPassword(), mode: 'server' })).catch(() => {}); }
  }
  return { ...hosting.profile(), key: hosting.keyOf() };
});
handle('hosting:resetKey', async () => {
  hosting.resetKey();
  if (server.running()) { const p = hosting.profile(); await tunnelCmd('host', tunnelOpts({ name: p.room, password: hosting.hostTunnelPassword(), mode: 'server' })); }
  return { ...hosting.profile(), key: hosting.keyOf() };
});
handle('hosting:importWorld', ({ name, overwrite }) => { hosting.importWorld(name, overwrite); return { ...hosting.profile(), worlds: hosting.worlds() }; });
handle('hosting:newWorld', (name) => { hosting.newWorld(name); return { ...hosting.profile(), worlds: hosting.worlds() }; });
handle('hosting:parseKey', (key) => { const k = hosting.parseKey(key); return { name: k.name, password: k.password, radmin: k.radmin, id: k.id, key: k.key }; });
// войти на сервер по ключу: туннель до хозяина → игра заходит на 127.0.0.1
handle('hosting:join', async ({ key, password }) => {
  const k = hosting.parseKey(key);
  if (k.password && !password) throw new Error('У сервера пароль — введи его');
  if (server.running()) throw new Error('Пока работает твой сервер, туннель занят им. Останови свой сервер, чтобы зайти к другому.');
  const o = tunnelOpts({ name: k.room, password: hosting.tunnelPassword(k.secret, password || ''), mode: 'server' });
  await tunnelCmd('join', o);
  return { ok: true, name: k.name, radmin: k.radmin };
});
handle('hosting:leave', () => (tunnelWin ? tunnelCmd('leave') : true));
handle('radmin:status', () => hosting.radmin());
// каталог серверов от автора (вкладка «Сервера» у всех) + кто сейчас в сети
let srvPresence = {};
ipcMain.on('srv-presence', (e, { id, info }) => {
  if (!scoresWin || e.sender !== scoresWin.webContents) return;
  srvPresence[id] = info && typeof info === 'object' ? { online: !!info.online, players: Number(info.players) || 0, max: Number(info.max) || 0, at: Number(info.at) || 0 } : null;
  send('servers-presence', srvPresence);
});
handle('catalog:list', async () => {
  const c = await pack.readCatalog();
  const ids = c.servers.map((x) => x.id);
  try { const w = await scoresWorker(); w.webContents.send('scores-cmd', { cmd: 'srvWatch', opts: { ids } }); } catch (_) {}
  return { servers: c.servers.filter((x) => !x.hidden), presence: srvPresence };
});
handle('catalog:author', async () => (await pack.readCatalog()).servers);
handle('catalog:save', async (entry) => {
  const k = hosting.parseKey(entry.key);
  return (await pack.writeCatalog((c) => {
    const i = c.servers.findIndex((x) => x.id === k.id);
    const prev = i >= 0 ? c.servers[i] : {};
    const next = { ...prev, ...entry, id: k.id, key: k.key, name: entry.name || prev.name || k.name, addedAt: prev.addedAt || Date.now() };
    if (i >= 0) c.servers[i] = next; else c.servers.push(next);
  }, 'Сервера: ' + (entry.name || k.name))).servers;
});
handle('catalog:remove', async (id) => (await pack.writeCatalog((c) => { c.servers = c.servers.filter((x) => x.id !== id); }, 'Сервера: убран')).servers);
async function packVersions() {
  const s = store.get();
  let manifest = null;
  try { manifest = await pack.chosenManifest(); } catch (_) {}
  return {
    mcVersion: (manifest && manifest.minecraft) || s.minecraftVersion,
    neoVersion: (manifest && manifest.loader && manifest.loader.version) || s.neoforgeVersion
  };
}
handle('server:status', () => server.status());
powerMonitor.on('shutdown', () => { if (server.running()) server.stop(); });
handle('server:start', async () => {
  try { return await server.start(await packVersions(), progress); } finally { progress(null); }
});
handle('server:stop', () => server.stop());
handle('server:syncMods', () => server.syncMods());
handle('server:previewMods', () => server.previewMods());
handle('server:command', (text) => server.command(text));
handle('server:openDir', () => { fs.mkdirSync(server.dir(), { recursive: true }); shell.openPath(server.dir()); return true; });

// ---------------- друзья и отряд (лобби в главном меню игры) ----------------
friendsApi = require('./friends.cjs')({
  handle, ipcMain, send, store, auth, extras, scoresWorker, scoresContents: () => (scoresWin && !scoresWin.isDestroyed() ? scoresWin.webContents : null),
  currentAcc, profile, setProfile, getGame: () => game, isBusy: () => busy, playGame, server, hosting, character: () => characters.current(),
  tunnelCmd, tunnelOpts, tunnelState: () => tunnelState, version: app.getVersion(), win: () => win, Notification, whenReady: () => app.whenReady(),
  startServer: async (opts) => { try { return await server.start(await packVersions(), progress, opts); } finally { progress(null); } }
});
let studioReleased = false;
let friendsQuit = false;
app.on('before-quit', (e) => {
  // окно игры встроено в Студию — сначала вернуть его на место (иначе Windows закроет его вместе со Студией)
  if (studioWins && !studioReleased) {
    studioReleased = true;
    if (studioWins.embedded()) { e.preventDefault(); studioWins.shutdown().finally(() => app.quit()); return; }
    studioWins.shutdown();
  }
  // друзья: «не в сети» на брокер и выйти из отряда (успевает за полсекунды)
  if (friendsApi && !friendsQuit) { friendsQuit = true; e.preventDefault(); try { friendsApi.shutdown(); } catch (_) {} setTimeout(() => app.quit(), 500); return; }
  if (quitting) return;
  if (server.running() || tunnelWin) {
    e.preventDefault();
    quitting = true;
    Promise.all([server.stop(), tunnelWin ? tunnelCmd('shutdown').then(() => new Promise((r) => setTimeout(r, 700))) : null])
      .finally(() => { if (tunnelWin && !tunnelWin.isDestroyed()) tunnelWin.destroy(); app.quit(); });
  }
});


// ---------- папка игры: нашлась ли сборка, переименование, перенос ----------
function hasPackIn(d) { try { return fs.existsSync(path.join(d, '.villagers', 'state.json')); } catch (_) { return false; } }
function samePath(a, b) { return !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase(); }
// сборка уже скачивалась сюда, а теперь папки нет (переименовали/перенесли) — не качаем заново молча
function dirStatus() {
  const s = store.get();
  const d = s.gameDir;
  const exists = fs.existsSync(d);
  const has = hasPackIn(d);
  if (has && !s.lastPackDir) store.set({ lastPackDir: d });
  const lost = !has && !pack.isAuthorHome(d) && samePath(s.lastPackDir, d);
  let candidates = [];
  if (lost) {
    // ищем рядом: папка с нашей сборкой с другим названием
    try {
      const parent = path.dirname(d);
      candidates = fs.readdirSync(parent, { withFileTypes: true })
        .filter((e) => e.isDirectory() && hasPackIn(path.join(parent, e.name)))
        .map((e) => path.join(parent, e.name)).slice(0, 5);
    } catch (_) {}
  }
  return { path: d, name: path.basename(d), exists, hasPack: has, lost, candidates };
}
function dirBusyCheck() {
  if (game) throw new Error('Сначала закрой игру');
  if (busy) throw new Error('Лаунчер сейчас занят — подожди');
  if (server.running()) throw new Error('Сначала выключи сервер (раздел «Сеть»)');
  if (tunnelState.active) throw new Error('Сначала выключи комнату (раздел «Сеть»)');
}
function setGameDir(d) {
  const s = store.get();
  const patch = { gameDir: d };
  if (samePath(s.authorSourceDir, s.gameDir)) patch.authorSourceDir = d;
  if (hasPackIn(d)) patch.lastPackDir = d;
  store.set(patch);
}
// выбрать папку: если выбрали «родителя», а сборка лежит внутри — берём её
handle('game:useDir', (d) => {
  if (!d) return null;
  let pick = d;
  if (!hasPackIn(d)) {
    try {
      const inner = fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory() && hasPackIn(path.join(d, e.name)));
      if (inner.length === 1) pick = path.join(d, inner[0].name);
    } catch (_) {}
  }
  setGameDir(pick);
  return dirStatus();
});
handle('game:freshDir', () => { store.set({ lastPackDir: null }); return dirStatus(); });
const BAD_NAME = /[<>:"/\\|?*\x00-\x1f]/;
handle('game:renameDir', async (name) => {
  dirBusyCheck();
  name = String(name || '').trim().replace(/[. ]+$/, '');
  if (!name || BAD_NAME.test(name) || name === '.' || name === '..') throw new Error('Такое название папки нельзя: без символов < > : " / \\ | ? *');
  const from = store.get().gameDir;
  const to = path.join(path.dirname(from), name);
  store.profiles.validate({gameDir:to});
  if (samePath(from, to) && path.basename(from) === name) return dirStatus();
  if (!samePath(from, to) && fs.existsSync(to)) throw new Error('Папка «' + name + '» уже есть рядом — выбери другое название');
  if (fs.existsSync(from)) {
    try { await fs.promises.rename(from, to); }
    catch (e) { throw new Error('Не получилось переименовать: папка чем-то занята (открыта в Проводнике или другой программе?). ' + (e.code || e.message)); }
  }
  setGameDir(to);
  return dirStatus();
});
handle('game:moveDir', async (parent) => {
  dirBusyCheck();
  if (!parent) return dirStatus();
  const from = store.get().gameDir;
  const to = path.join(parent, path.basename(from));
  store.profiles.validate({gameDir:to});
  if (samePath(from, to)) return dirStatus();
  if (path.resolve(to).toLowerCase().startsWith(path.resolve(from).toLowerCase() + path.sep)) throw new Error('Нельзя перенести папку внутрь самой себя');
  if (fs.existsSync(to)) throw new Error('В выбранном месте уже есть папка «' + path.basename(from) + '»');
  if (fs.existsSync(from)) {
    setBusy('move');
    try {
      try { await fs.promises.rename(from, to); }
      catch (e) {
        if (e.code !== 'EXDEV') throw new Error('Не получилось перенести: папка чем-то занята. ' + (e.code || e.message));
        // другой диск: копируем, потом убираем старую
        progress({ stage: 'move', text: 'Переношу папку игры на другой диск…', indeterminate: true });
        await fs.promises.cp(from, to, { recursive: true, errorOnExist: true, force: false });
        await fs.promises.rm(from, { recursive: true, force: true });
      }
    } finally { setBusy(null); progress(null); }
  }
  setGameDir(to);
  return dirStatus();
});

// ---------------- запуск игры ----------------
const teamRemote=require('./team-github.cjs').service(store,undefined,undefined,early);
require('./team.cjs')({
  handle,store,pack,shell,dialog,remote:teamRemote,window:()=>win,early,progress,
  lock:()=>{dirBusyCheck();setBusy('team');},unlock:()=>setBusy(null),
  copy:text=>require('electron').clipboard.writeText(text),
  play:dir=>{dirBusyCheck();return playGame({},dir);}
});
handle('game:status', () => ({ running: !!game, busy, what: busyWhat }));

async function prepareGame({ verify = false, update = false, noUpdate = false } = {}) {
  const s = store.get();
  const gameDir = s.gameDir;
  // прошлый запуск упал из-за повреждённой установки: переустановить NeoForge и проверить все файлы
  const repair = s.repairPending;
  if (repair) {
    verify = true;
    if (repair.neo && !s.sky) {
      try {
        const neoV = s.neoforgeVersion;
        progress({ stage: 'neo', text: 'Чиню установку NeoForge…', indeterminate: true });
        for (const d of [path.join(mc.VER_DIR, 'neoforge-' + neoV), path.join(mc.LIB_DIR, 'net', 'neoforged', 'minecraft-client-patched')]) fs.rmSync(d, { recursive: true, force: true });
      } catch (e) { console.error('repair neo', e); }
    }
  }
  if (dirStatus().lost && !verify) throw new Error('Сборка не найдена в папке «' + gameDir + '». Если ты переименовал или перенёс папку — укажи её в «Настройках», иначе нажми «Скачать заново» в баннере сверху.');
  fs.mkdirSync(gameDir, { recursive: true });
  let manifest = null;
  if (!pack.isAuthorHome(gameDir)) {
    progress({ stage: 'pack', text: 'Проверяю обновления сборки…', indeterminate: true });
    try {
      manifest = await pack.chosenManifest();
    } catch (e) {
      const st = pack.readState(gameDir);
      if (e.code === 'closed') {
        if (!st.version) throw new Error(e.message);
        progress({ stage: 'pack', text: 'Обновления сборки закрыты автором — запускаю то, что уже скачано', indeterminate: true });
      } else {
        if (!st.version) throw new Error('Нет связи с GitHub, а сборка ещё не скачана: ' + e.message);
        progress({ stage: 'pack', text: 'Нет связи, запускаю то, что уже скачано', indeterminate: true });
      }
    }
  }
  const versions = {
    mcVersion: (manifest && manifest.minecraft) || s.minecraftVersion,
    neoVersion: (manifest && manifest.loader && manifest.loader.version) || s.neoforgeVersion
  };
  const installed = await mc.installAll(versions, progress, { verify });
  const have = pack.readState(gameDir).version;
  // «Играть без обновления» — остаёмся на своей версии; «Обновить и играть» — обновляем, даже если автообновление выключено
  if (manifest && (verify || !have || (!noUpdate && (update || s.autoUpdatePack)))) {
    await pack.sync(manifest, gameDir, progress, { verify });
  }
  if (s.sky && !pack.isAuthorHome(gameDir) && !noUpdate && (manifest || have)) {
    try {
      await require('./shaders.cjs').install(gameDir, installed.javaPath, progress);
    } catch (error) {
      send('game-log', ['[shaderpacks] ' + error.message]);
      send('toast', {kind:'warn', text:'Не все шейдеры установлены. Лаунчер повторит попытку при следующем запуске.'});
    }
  }
  if (hasPackIn(gameDir) && !samePath(store.get().lastPackDir, gameDir)) store.set({ lastPackDir: gameDir });
  if (repair) store.set({ repairPending: null });
  return { installed, gameDir };
}

handle('game:verify', async () => {
  if (game) throw new Error('Сначала закрой игру');
  if (busy) throw new Error(busyWhat === 'publish' ? 'Идёт заливка сборки — подожди, пока она закончится' : 'Лаунчер ещё занят');
  setBusy('verify');
  try {
    await prepareGame({ verify: true });
    return true;
  } finally { setBusy(null); progress(null); }
});

async function playGame(opts = {}, teamDir = null) {
  if (game) throw new Error('Игра уже запущена');
  if (busy) throw new Error(busyWhat === 'publish' ? 'Идёт заливка сборки — играть можно будет, когда она закончится' : 'Лаунчер ещё занят');
  setBusy('play');
  send('game-state', { state: 'preparing' });
  try {
    // 1.3.54–1.3.55 по ошибке отключали ранний экран после вылета из-за битых библиотек — возвращаем один раз
    if (!store.get().earlyFix56) store.set({ earlyFix56: true, earlyWindowOff: false, splashCrashed: false });
    const s = store.get();
    const account = await auth.prepare(s.selectedAccount);
    const { installed, gameDir } = teamDir
      ? { gameDir:teamDir, installed:await mc.installAll({mcVersion:'1.20.1',neoVersion:'47.4.10'},progress,{verify:false}) }
      : await prepareGame({ update: !!opts.update, noUpdate: !!opts.noUpdate });
    if (account.type === 'ely') {
      progress({ stage: 'auth', text: 'Подключаю Ely.by', indeterminate: true });
      await mc.ensureAuthlibInjector();
    }
    fs.mkdirSync(path.join(gameDir, 'skinkokk'), { recursive: true });
    try { characters.writeFile(gameDir); } catch (e) { console.error('character file', e); } // персонаж этого аккаунта
    // полный экран — через options.txt: окно создаётся обычным и разворачивается уже после запуска (аргумент --fullscreen ронял игру при создании окна)
    if (!s.sky) try { splash.setFullscreenOption(gameDir, !!s.fullscreen && !s.fullscreenCrashed); } catch (e) { send('game-log', ['[launcher] полный экран не записан: ' + e.message]); }
    // после падения при создании окна — без раннего окна NeoForge вовсе (ни своей заставки, ни лисы): окно создаёт сама игра
    const earlyOff = !!(s.earlyWindowOff || s.splashCrashed);
    const splashJar = s.sky ? null : splash.prepare({ enabled: s.customSplash !== false && !earlyOff, early: !earlyOff, gameDir, libDir: mc.LIB_DIR, log: (l) => send('game-log', [l]) });
    // quickPlayWorld — имя папки одиночного мира в saves (кнопка «Запустить игру в этом мире» в Студии)
    let quickPlayWorld = null;
    if (opts.quickPlayWorld) {
      const w = String(opts.quickPlayWorld);
      if (/[\\/]/.test(w) || w === '.' || w === '..' || !fs.existsSync(path.join(gameDir, 'saves', w, 'level.dat'))) throw new Error('Мир «' + w + '» не найден в папке saves — обнови список миров в Студии');
      quickPlayWorld = w;
    }
    const launch = mc.buildLaunch({ ...installed, account, gameDir, quickPlay: opts.quickPlay, quickPlayWorld, extraClasspath: splashJar ? [splashJar] : [] });
    progress({ stage: 'launch', text: 'Запускаю Minecraft…', indeterminate: true });
    if (friendsApi) friendsApi.beforeLaunch(gameDir);
    const proc = spawn(launch.javaPath, launch.args, { cwd: launch.cwd, windowsHide: false, detached: false });
    game = { proc, started: Date.now(), worldAt: 0, worldMs: 0 };
    // «Наиграно» — только время в мире (одиночном или на сервере), без загрузки игры и главного меню
    const worldOn = () => { if (game && !game.worldAt) game.worldAt = Date.now(); };
    const worldOff = () => { if (game && game.worldAt) { game.worldMs += Date.now() - game.worldAt; game.worldAt = 0; } };
    let tail = [];
    let shown = false;
    // поломки установки, которые лаунчер умеет чинить сам (ловим по строкам лога игры)
    const broken = { neo: false, jars: new Set() };
    const onLine = (d) => {
      const lines = d.toString('utf8').split(/\r?\n/).filter(Boolean);
      for (const l of lines) {
        if (/Mod ID: 'minecraft'.*Actual version: '\[MISSING\]'/.test(l)) broken.neo = true;
        if (/Loading ImmediateWindowProvider /.test(l)) broken.splash = true;
        // только строки лога ([время] [поток/уровень] ...): в тексте отчёта о вылете тоже есть «Backend library: LWJGL»,
        // и раньше из-за него падение при создании окна считалось «игра уже открылась» — запасной запуск не включался
        if (/^\[[^\]]*\].*(Setting user:|Backend library: LWJGL)/.test(l)) broken.started = true;
        if (/AdvancementTree\/\]: Loaded \d+ advancements/.test(l)) worldOn();
        else if (/Client disconnected with reason|\/\]: Stopping server|Disconnecting voicechat|\[CHAT\] Disconnected/.test(l)) worldOff();
        if (/^---- Minecraft Crash Report ----/.test(l)) broken.crashText = [];
        if (broken.crashText && broken.crashText.length < 4000) broken.crashText.push(l);
        const z = /from mod ([^\s,]+\.jar), cause java\.util\.zip\.ZipException/.exec(l) || /ZipException[^\n]*?([\w.+\-]+\.jar)/.exec(l);
        if (z) broken.jars.add(path.basename(z[1]));
      }
      tail.push(...lines);
      if (tail.length > 400) tail = tail.slice(-400);
      send('game-log', lines);
      if (!shown && !broken.crashText && lines.some((l) => /^\[[^\]]*\].*(Backend library: LWJGL|Setting user:|Loading \d+ mods)/i.test(l))) {
        shown = true;
        send('game-state', { state: 'running' });
        const act = store.get().afterLaunch;
        if (act === 'minimize') win && win.minimize();
        else if (act === 'hide') win && win.hide();
        else if (act === 'close') setTimeout(() => win && win.close(), 1500);
      }
    };
    proc.stdout.on('data', onLine);
    proc.stderr.on('data', onLine);
    proc.on('error', (e) => send('game-log', ['[launcher] ' + e.message]));
    proc.on('close', (code) => {
      const startedAt = game.started;
      const played = Date.now() - game.started;
      worldOff();
      const inWorld = game.worldMs;
      game = null;
      if (studioWins) studioWins.onGameExit();
      const s2 = store.get();
      store.set({ playTimeMs: (s2.playTimeMs || 0) + inWorld, lastPlayed: Date.now() });
      if (win && !win.isDestroyed()) { win.show(); win.restore(); }
      // игра упала, не успев открыть окно, а грузилась с ранним окном NeoForge (нашим или лисой) — дальше запускаем без него:
      // на части компьютеров передача раннего окна игре роняет её (у друга с NVIDIA падали и наша заставка, и лиса, а без раннего окна — запускается)
      // не хватает класса библиотеки/игры (NoClassDefFoundError и т.п.) — это битые файлы, а не окно: чиним файлы, окно не трогаем
      const crashTxt = (broken.crashText || []).join('\n');
      const missingClass = /(NoClassDefFoundError|ClassNotFoundException)[^\n]*?(it[./]unimi|com[./]google|com[./]mojang|org[./]lwjgl|io[./]netty|org[./]apache|net[./]minecraft|joptsimple|org[./]joml|com[./]ibm|oshi)/.test(crashTxt)
        || /Pre-bootstrap|Initializing bootstrap/.test(crashTxt);
      if (!teamDir && code !== 0 && code !== null && missingClass && !broken.started) {
        store.set({ repairPending: { neo: true, verify: true, at: Date.now() } });
        send('toast', { kind: 'warn', text: 'Игра не запустилась: повреждены файлы Minecraft/NeoForge. Нажми «Играть» ещё раз — лаунчер перепроверит и перекачает их.' });
      }
      if (!teamDir && code !== 0 && code !== null && broken.splash && !broken.started && !missingClass && played < 5 * 60e3 && !s2.earlyWindowOff) {
        store.set({ splashCrashed: true, earlyWindowOff: true });
        send('toast', { kind: 'warn', text: 'Игра упала при создании окна. Экран загрузки NeoForge отключён — нажми «Играть» ещё раз.' });
      }
      // упала, не открыв окно, в полноэкранном режиме — дальше запускаем в окне (F11 в игре), пока игрок снова не включит полный экран
      if (!teamDir && code !== 0 && code !== null && s2.fullscreen && !broken.started && !missingClass && played < 5 * 60e3 && !s2.fullscreenCrashed) {
        store.set({ fullscreenCrashed: true });
        send('toast', { kind: 'warn', text: 'Игра упала при создании окна. Следующий запуск — в окне (полный экран в игре — F11). Нажми «Играть» ещё раз.' });
      }
      // повреждённая установка: битые jar удаляем (скачаются заново с полной проверкой), NeoForge переустановим при следующем запуске
      if (!teamDir && (broken.neo || broken.jars.size)) {
        const fixed = [];
        if (!pack.isAuthorHome(gameDir)) {
          for (const j of broken.jars) {
            try { fs.rmSync(path.join(gameDir, 'mods', j), { force: true }); fixed.push(j); } catch (_) {}
          }
        }
        store.set({ repairPending: { neo: broken.neo || !!(s2.repairPending && s2.repairPending.neo), verify: true, at: Date.now() } });
        send('toast', { kind: 'warn', text: 'Игра не запустилась из-за повреждённых файлов' + (broken.neo ? ' (установка Minecraft/NeoForge)' : '') + (fixed.length ? ': ' + fixed.join(', ') : '') + '. Нажми «Играть» ещё раз — лаунчер всё перекачает и проверит сам.' });
      }
      const crashed = code !== 0 && code !== null && played < 24 * 3600e3 && code !== 130;
      send('game-state', { state: 'stopped', code, crashed, tail: tail.slice(-80), report: crashed ? (readCrashReport(gameDir, startedAt) || (broken.crashText ? parseCrashReport(broken.crashText.join('\n'), 'отчёт из вывода игры') : null)) : null, fullscreen: !!s2.fullscreen, started: !!broken.started });
      if (friendsApi) friendsApi.onGameExit(code);
      if (!win || win.isDestroyed()) app.quit();
    });
    send('game-state', { state: 'starting' });
    if (friendsApi) friendsApi.onGameStart();
    return true;
  } catch (e) {
    send('game-state', { state: 'idle' });
    throw e;
  } finally {
    setBusy(null);
    progress(null);
  }
}
handle('game:play', (opts) => playGame(opts || {}));

// Отчёт о вылете, созданный этим запуском: причина коротко + полный текст (чтобы скопировать и прислать)
function readCrashReport(gameDir, startedAt) {
  try {
    const dir = path.join(gameDir, 'crash-reports');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.txt')).map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .filter((x) => x.t >= startedAt - 3000).sort((a, b) => b.t - a.t);
    // client-отчёт подробнее fml-отчёта
    const pick = files.find((x) => /-client\.txt$/.test(x.f)) || files[0];
    if (!pick) return null;
    return parseCrashReport(fs.readFileSync(path.join(dir, pick.f), 'utf8'), pick.f);
  } catch (_) { return null; }
}
function parseCrashReport(text, file) {
  try {
    const lines = text.split(/\r?\n/);
    const di = lines.findIndex((l) => l.startsWith('Description:'));
    const summary = [];
    if (di >= 0) {
      summary.push(lines[di].replace('Description:', '').trim());
      for (let i = di + 1; i < lines.length && summary.length < 14; i++) {
        const l = lines[i];
        if (!l.trim()) { if (summary.length > 1) break; continue; }
        if (/^\s+at /.test(l) && summary.filter((x) => /^\s+at /.test(x)).length >= 6) continue;
        summary.push(l);
      }
    }
    for (const l of lines) if (/^Caused by:/.test(l) && summary.length < 24) summary.push(l);
    const mods = lines.filter((l) => /^\s*Suspected Mods?:/.test(l) || /^\s*Mod File:/.test(l)).slice(0, 6);
    return { file, summary: summary.join('\n'), suspected: mods.join('\n'), text: text.slice(0, 200000) };
  } catch (_) { return null; }
}

handle('game:kill', () => { if (game) game.proc.kill(); return true; });

// ---------------- автообновление лаунчера ----------------
// На Mac лаунчер без подписи Apple — сам себя заменить не может; говорим о новой версии и даём ссылку.
function newer(a, b) { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; }
// кнопка «Проверить обновления»: лаунчер (сборка проверяется в окне сама)
let checkLauncher = async () => ({ state: 'dev', version: app.getVersion() });
handle('app:checkUpdates', () => checkLauncher());

// Обновление само: скачалось — как только лаунчер свободен (нет игры, заливки, сервера), тихо ставится и перезапускается.
let installNow = null;
function whenIdleInstall(version) {
  send('update-state', { state: 'ready', version });
  const tryIt = () => {
    if (game || busy || server.running()) { setTimeout(tryIt, 30000); return; }
    send('update-state', { state: 'installing', version });
    setTimeout(() => installNow && installNow(), 3000);
  };
  setTimeout(tryIt, 1500);
}

// Mac: лаунчер без подписи Apple — меняет себя сам: качает новую версию (zip), подменяет .app и запускается заново
function macUpdateCheck() {
  const netu = require('./net.cjs');
  let pending = null;
  const appPath = path.resolve(app.getPath('exe'), '..', '..', '..');
  const canSelf = () => {
    if (!appPath.endsWith('.app') || appPath.startsWith('/Volumes/')) return false;
    try { fs.accessSync(path.dirname(appPath), fs.constants.W_OK); return true; } catch (_) { return false; }
  };
  const check = async () => {
    if (pending) return { state: pending.ready ? 'ready' : 'downloading', version: pending.v };
    const rel = await netu.getJson('https://api.github.com/repos/kokkas56/VillagersLauncher/releases/latest');
    const v = String(rel.tag_name || '').replace(/^v/, '');
    if (!v || !newer(v, app.getVersion())) return { state: 'latest', version: app.getVersion() };
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const zip = (rel.assets || []).find((x) => x.name === `VillagersLauncher-mac-${arch}.zip`);
    const dmg = (rel.assets || []).find((x) => x.name === `VillagersLauncher-mac-${arch}.dmg`);
    if (!zip || !canSelf()) {
      const st = { state: 'manual', version: v, url: dmg ? dmg.browser_download_url : rel.html_url };
      send('update-state', st);
      return st;
    }
    pending = { v, ready: false };
    send('update-state', { state: 'downloading', version: v });
    (async () => {
      const dir = path.join(app.getPath('temp'), 'villagerslauncher-update-' + v);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'update.zip');
      await netu.downloadFile(zip.browser_download_url, file, { size: zip.size, onBytes: () => {} });
      require('child_process').execFileSync('ditto', ['-x', '-k', file, dir]);
      const fresh = fs.readdirSync(dir).find((n) => n.endsWith('.app'));
      if (!fresh) throw new Error('в архиве нет приложения');
      const newApp = path.join(dir, fresh);
      installNow = () => {
        const q = (x) => "'" + String(x).replace(/'/g, "'\\''") + "'";
        const script = `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.5; done; rm -rf ${q(appPath)} && mv ${q(newApp)} ${q(appPath)}; xattr -dr com.apple.quarantine ${q(appPath)} 2>/dev/null; open ${q(appPath)}`;
        spawn('/bin/sh', ['-c', script], { detached: true, stdio: 'ignore' }).unref();
        app.quit();
      };
      pending.ready = true;
      whenIdleInstall(v);
    })().catch((e) => {
      pending = null;
      send('update-state', { state: 'manual', version: v, url: dmg ? dmg.browser_download_url : rel.html_url, error: e.message });
    });
    return { state: 'downloading', version: v };
  };
  checkLauncher = check;
  handle('app:installUpdate', () => { if (installNow) installNow(); });
  setTimeout(() => check().catch(() => {}), 5000);
  setInterval(() => check().catch(() => {}), 3 * 3600e3);
}

function setupUpdater() {
  if (DEV || !app.isPackaged) return;
  if (portableRoot) {
    checkLauncher = require('./portable-update.cjs')({
      root:portableRoot, newer, send,
      ready(version) {
        installNow = () => {
          if (game || busy || server.running()) {
            whenIdleInstall(version);
            return;
          }
          installNow = null;
          app.quit();
        };
        whenIdleInstall(version);
      }
    });
    handle('app:installUpdate', () => {
      if (installNow && !game && !busy && !server.running()) installNow();
    });
    return;
  }
  if (process.platform === 'darwin') { macUpdateCheck(); return; }
  let autoUpdater;
  try { autoUpdater = require('electron-updater').autoUpdater; } catch (_) { return; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  let ready = null;
  autoUpdater.on('update-available', (i) => send('update-state', { state: 'downloading', version: i.version }));
  autoUpdater.on('download-progress', (p) => send('update-state', { state: 'downloading', percent: p.percent }));
  // тихая установка (без окна установщика) и сразу запуск новой версии
  installNow = () => autoUpdater.quitAndInstall(true, true);
  autoUpdater.on('update-downloaded', (i) => { ready = i.version; whenIdleInstall(i.version); });
  autoUpdater.on('error', () => {});
  handle('app:installUpdate', () => installNow());
  checkLauncher = async () => {
    if (ready && newer(ready, app.getVersion())) return { state: 'ready', version: ready };
    const r = await autoUpdater.checkForUpdates();
    const v = r && r.updateInfo && r.updateInfo.version;
    if (v && newer(v, app.getVersion())) return { state: 'downloading', version: v };
    return { state: 'latest', version: app.getVersion() };
  };
  setTimeout(() => autoUpdater.checkForUpdates().catch(() => {}), 4000);
  setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 3 * 3600e3);
}
