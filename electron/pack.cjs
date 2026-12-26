// Сборка MineVillagers: синхронизация у игроков и публикация автором через GitHub Releases.
const fs = require('fs');
const path = require('path');
const store = require('./store.cjs');
const netu = require('./net.cjs');
const early = require('./early.cjs');

const SCHEMA = 1;
const sky = require('./sky.cjs');
const configs = require('./managed-configs.cjs');

// ---------- маски игнора (как в .gitignore, упрощённо) ----------
function globToRe(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 1] === '/') i++; } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '[') { const j = glob.indexOf(']', i); re += glob.slice(i, j + 1); i = j; }
    else re += c.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  return re;
}
function makeIgnore(patterns) {
  const res = (patterns || []).map((p) => {
    p = p.trim().replace(/^\//, '');
    if (!p) return null;
    const dirOnly = p.endsWith('/');
    if (dirOnly) p = p.slice(0, -1) + '/**';
    const anchored = p.includes('/');
    const body = globToRe(p);
    return new RegExp(anchored ? `^${body}$` : `(^|/)${body}$`, 'i');
  }).filter(Boolean);
  return (rel) => res.some((r) => r.test(rel));
}

// ---------- кеш хешей ----------
function hashCache(dir) {
  const file = path.join(dir, '.villagers', 'hashcache.json');
  let data = {};
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {}
  let dirty = false;
  return {
    async sha1(abs, force) {
      const st = await fs.promises.stat(abs);
      const c = data[abs];
      if (!force && c && c.size === st.size && c.mtime === st.mtimeMs) return c.sha1;
      const sha1 = await netu.sha1File(abs);
      data[abs] = { size: st.size, mtime: st.mtimeMs, sha1 };
      dirty = true;
      return sha1;
    },
    save() {
      if (!dirty) return;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data));
    }
  };
}

function walk(root, rel, out) {
  let list;
  try { list = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch (_) { return; }
  for (const e of list) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) walk(root, r, out);
    else if (e.isFile()) out.push(r);
  }
}

// Список файлов сборки в папке автора
// Режим full: вся папка игры, кроме личного (packExclude) и масок ignore; личные настройки (seedFiles) — помечаются seed
const ALWAYS_SKIP = ['.replay_cache/', 'ffmpeg*/', 'studio/undo/', '.trash/', 'schematics/uploaded/', 'hs_err_pid*.log', '.villagers/', 'crash-reports/', 'logs/'];

function packFilters(s = store.get()) {
  // мусор, который никогда не нужен в сборке (у тех, у кого packExclude уже сохранён старым списком)
  const ignored = makeIgnore([...(s.ignore || []), ...ALWAYS_SKIP]);
  const excluded = makeIgnore(s.packExclude || []);
  const seeds = makeIgnore(s.seedFiles || []);
  return { ignored, excluded, seeds, full: (s.packMode || 'full') === 'full' };
}

function walkFiltered(root, rel, out, skipDir) {
  let list;
  try { list = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch (_) { return; }
  for (const e of list) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) { if (!skipDir(r)) walkFiltered(root, r, out, skipDir); }
    else if (e.isFile()) out.push(r);
  }
}

function listSourceFiles(dir, s = store.get()) {
  if (s.sky) return sky.source(dir);
  const f = packFilters(s);
  const rels = [];
  if (f.full) {
    // сиды кладём, даже если их папка/файл попали под общие маски (например options.txt)
    walkFiltered(dir, '', rels, (r) => f.excluded(r + '/') || f.excluded(r + '/x') || f.ignored(r + '/x'));
  } else {
    for (const d of s.syncDirs) walk(dir, d, rels);
  }
  return rels.filter((r) => {
    if (r.endsWith('.part') || r.endsWith('.disabled')) return false;
    if (f.seeds(r)) return true;
    return !f.ignored(r) && !f.excluded(r);
  }).map((r) => ({ path: r, seed: f.seeds(r) }));
}

// Верхние папки игры: что уходит в сборку и сколько весит (для вкладки «Автор»)
function topLevelSummary(dir, files) {
  const s = store.get();
  const f = packFilters(s);
  const map = new Map();
  let list = [];
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) {}
  for (const e of list) {
    const name = e.isDirectory() ? e.name + '/' : e.name;
    map.set(name, { name, dir: e.isDirectory(), included: false, files: 0, size: 0, excludedBy: f.excluded(e.isDirectory() ? e.name + '/x' : e.name) ? 'exclude' : (f.ignored(e.isDirectory() ? e.name + '/x' : e.name) ? 'ignore' : null) });
  }
  for (const fl of files) {
    const top = fl.path.includes('/') ? fl.path.split('/')[0] + '/' : fl.path;
    const m = map.get(top) || { name: top, dir: top.endsWith('/'), files: 0, size: 0 };
    m.included = true; m.files++; m.size += fl.size || 0;
    map.set(top, m);
  }
  return [...map.values()].sort((a, b) => (b.included - a.included) || b.size - a.size || a.name.localeCompare(b.name));
}

async function scanSource(dir, onProgress, force=false) {
  const files = listSourceFiles(dir);
  const cache = hashCache(dir);
  const out = [];
  let i = 0;
  for (const it of files) {
    const abs = it.abs || path.join(dir, it.path);
    let st;
    try { st = fs.statSync(abs); } catch (e) { if(force)throw e;continue; }
    const e = { path: it.path, size: st.size, sha1: await cache.sha1(abs,force) };
    if (it.seed) e.seed = true;
    out.push(e);
    if (onProgress && ++i % 25 === 0) onProgress({ stage: 'scan', text: `Проверяю файлы ${i}/${files.length}`, bytes: i, total: files.length });
  }
  cache.save();
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

// ---------- чтение опубликованной сборки ----------
function repo() { return store.get().packRepo; }

async function latestManifest() {
  if(store.get().sky) return early.latest();
  const res = await netu.fetchRaw(`https://github.com/${repo()}/releases/latest/download/manifest.json`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('Не удалось получить сборку: HTTP ' + res.status);
  return res.json();
}

/** Что ставить игроку: закреплённая версия (публичная или ранняя), иначе новейшая из публичной и ранней (если есть доступ). */
async function chosenManifest() {
  if(store.get().local)return null;
  const s = store.get();
  if(s.sky) {
    const m = s.pinnedPackVersion && s.pinnedEarly ? await early.manifest(s.pinnedPackVersion) : await early.latest();
    if(!m) throw Object.assign(Error('NotYourSpace · нужен код доступа или выпуск ещё не опубликован'),{code:'closed'});
    return m;
  }
  if (s.pinnedPackVersion) {
    if (s.pinnedEarly) { try { return await early.manifest(s.pinnedPackVersion); } catch (_) { return manifestByTag(String(s.pinnedPackVersion).replace('early-', 'pack-')); } }
    if (await publicClosed() && !pack_isAuthor()) { let acc = false; try { acc = !!(await early.status()).access; } catch (_) {} if (!acc) { const err = new Error('Сборка сейчас доступна только по раннему доступу.'); err.code = 'closed'; throw err; } }
    return manifestByTag(s.pinnedPackVersion);
  }
  const pub = await latestManifest();
  let st = null;
  try {
    st = await early.status();
    if (s.useEarly !== false && st.enabled && st.access) {
      const e = await early.latest();
      if (e && (!pub || e.version > pub.version)) return e;
    }
  } catch (_) {}
  // автор закрыл открытые версии: скачать сборку можно только с ранним доступом (у кого уже скачано — играют своей)
  if (await publicClosed() && !(st && st.access) && !pack_isAuthor()) {
    const err = new Error('Сборка сейчас доступна только по раннему доступу — код можно получить на Boosty автора. Если сборка уже скачана, она запустится как есть.');
    err.code = 'closed';
    throw err;
  }
  return pub;
}
async function publicClosed() { try { const c = await early.config(); return !!(c && c.publicClosed); } catch (_) { return false; } }
function pack_isAuthor() { try { return !!store.getSecret('githubToken') && !!store.get().authorMode; } catch (_) { return false; } }

async function manifestByTag(tag) {
  return netu.getJson(`https://github.com/${repo()}/releases/download/${tag}/manifest.json`);
}

function ghHeaders(token) {
  const h = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (token) h.Authorization = 'Bearer ' + token;
  return h;
}

async function gh(method, url, token, body, extraHeaders) {
  const res = await netu.fetchRaw(url.startsWith('http') ? url : `https://api.github.com${url}`, {
    method,
    headers: { ...ghHeaders(token), ...(body && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}), ...(extraHeaders || {}) },
    body: body ? (Buffer.isBuffer(body) ? body : JSON.stringify(body)) : undefined
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
  if (!res.ok) {
    const msg = (data && data.message) || `HTTP ${res.status}`;
    const e = new Error(`GitHub: ${msg}`);
    e.status = res.status;
    throw e;
  }
  return data;
}

// загрузка файла в выпуск: с ограничением по времени и повторами (большие файлы иногда «зависают» на полпути);
// 422 «уже есть» — если такой же размер, считаем загруженным, иначе удаляем и льём заново
async function uploadAsset(R, rel, name, buf, token, contentType = 'application/octet-stream', tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    const ac = new AbortController();
    const ms = 90000 + Math.ceil(buf.length / (256 * 1024)) * 1000; // ~минута + секунда на каждые 256 КБ
    const tm = setTimeout(() => ac.abort(), ms);
    try {
      const res = await netu.fetchRaw(`https://uploads.github.com/repos/${R}/releases/${rel.id}/assets?name=${encodeURIComponent(name)}`, {
        method: 'POST', headers: { ...ghHeaders(token), 'Content-Type': contentType }, body: buf, signal: ac.signal
      });
      const text = await res.text();
      if (res.ok) return JSON.parse(text);
      if (res.status === 422) {
        const cur = await gh('GET', `/repos/${R}/releases/${rel.id}/assets?per_page=100`, token).catch(() => []);
        const a = (cur || []).find((x) => x.name === name);
        if (a && a.size === buf.length && a.state === 'uploaded') return a;
        if (a) await gh('DELETE', `/repos/${R}/releases/assets/${a.id}`, token).catch(() => {});
      }
      let msg = text; try { msg = JSON.parse(text).message || text; } catch (_) {}
      last = new Error('GitHub: ' + name + ': ' + (msg || ('HTTP ' + res.status)));
    } catch (e) {
      last = new Error('Не залился ' + name + ': ' + (e.name === 'AbortError' ? 'слишком долго' : e.message));
    } finally { clearTimeout(tm); }
    await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
  }
  throw last;
}

// скачать файл выпуска с повторами
async function fetchAsset(url, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await netu.fetchRaw(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) { last = e; await new Promise((r) => setTimeout(r, 1500 * (i + 1))); }
  }
  throw last;
}

// брошенные черновики с этой меткой (прошлые прерванные попытки) — убрать
async function dropDrafts(R, tag, token) {
  try {
    const all = await gh('GET', `/repos/${R}/releases?per_page=100`, token);
    for (const r of all) if (r.draft && r.tag_name === tag) await gh('DELETE', `/repos/${R}/releases/${r.id}`, token).catch(() => {});
  } catch (_) {}
}

async function listReleases() {
  if(store.get().local||store.get().sky)return [];
  const token = store.getSecret('githubToken');
  const list = await gh('GET', `/repos/${repo()}/releases?per_page=50`, token);
  let latestId = null;
  try { latestId = (await gh('GET', `/repos/${repo()}/releases/latest`, token)).id; } catch (_) {}
  return list.filter((r) => r.tag_name.startsWith('pack-') && !r.draft && (r.assets || []).some((a) => a.name === 'manifest.json')).map((r) => ({
    id: r.id, tag: r.tag_name, name: r.name, body: r.body, date: r.published_at, latest: r.id === latestId, hidden: !!r.prerelease,
    version: parseInt(r.tag_name.slice(5), 10)
  }));
}

// ---------- синхронизация у игрока ----------
function statePath(gameDir) { return path.join(gameDir, '.villagers', 'state.json'); }
function readState(gameDir) {
  try { return JSON.parse(fs.readFileSync(statePath(gameDir), 'utf8')); } catch (_) { return { version: 0, files: {} }; }
}
function writeState(gameDir, st) {
  fs.mkdirSync(path.dirname(statePath(gameDir)), { recursive: true });
  fs.writeFileSync(statePath(gameDir), JSON.stringify(st, null, 1));
}

function isAuthorHome(gameDir) {
  const s = store.get();
  return s.local || s.authorMode && path.resolve(gameDir).toLowerCase() === path.resolve(s.authorSourceDir).toLowerCase();
}

async function sync(manifest, gameDir, progress, { verify = false } = {}) {
  if (isAuthorHome(gameDir)) return { skipped: 'author' };
  const s = store.get();
  const st = readState(gameDir);
  const cache = hashCache(gameDir);
  if(manifest.minecraft!==s.minecraftVersion) throw Error('Сборка другого профиля');
  const managedOriginals={};
  const unchangedConfig=f=>s.sky&&!f.seed&&configs.managed(f.path)&&st.files[f.path]===f.sha1&&fs.existsSync(path.join(gameDir,f.path))&&!verify;
  const stage=s.sky ? await sky.stage({...manifest,files:manifest.files.filter(f=>!unchangedConfig(f))},gameDir,progress,verify) : null;
  const strict = new Set(s.sky ? ['mods'] : manifest.strictDirs || s.strictDirs);
  const disabled = new Set(s.disabledOptional || []);
  const backupRoot = path.join(gameDir, '.villagers', 'backup', new Date().toISOString().replace(/[:.]/g, '-'));
  const toGet = [];
  const newFiles = {};
  const seeds = {};
  let i = 0;
  const backup = (abs, rel) => {
    const dst = path.join(backupRoot, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.renameSync(abs, dst);
  };
  for (const f of manifest.files) {
    if (++i % 20 === 0) progress({ stage: 'pack', text: `Проверяю сборку ${i}/${manifest.files.length}`, bytes: i, total: manifest.files.length });
    const top = f.path.split('/')[0];
    const enabledAbs = path.join(gameDir, f.path);
    const disabledAbs = enabledAbs + '.disabled';
    const wantDisabled = f.optional && disabled.has(f.path);
    const target = wantDisabled ? disabledAbs : enabledAbs;
    const other = wantDisabled ? enabledAbs : disabledAbs;
    if (f.optional && fs.existsSync(other) && !fs.existsSync(target)) fs.renameSync(other, target);
    else if (fs.existsSync(other)) fs.rmSync(other, { force: true });
    if (f.seed) {
      // личная настройка (клавиши, графика): кладём только если её ещё нет, потом не трогаем
      seeds[f.path] = true;
      if (!fs.existsSync(target)) toGet.push({ ...f, file: target });
      continue;
    }
    newFiles[f.path] = f.sha1;
    if(s.sky&&configs.managed(f.path)){
      if(unchangedConfig(f)){
        managedOriginals[f.path]=st.managedOriginals?.[f.path];
        continue;
      }
      const staged=path.join(stage,f.path);
      const src=fs.existsSync(target)&&await cache.sha1(target,true)===f.sha1?target:staged;
      const incoming=fs.readFileSync(src,'utf8');
      if(require('crypto').createHash('sha1').update(incoming).digest('hex')!==f.sha1)
        throw Error('Настройка повреждена: '+f.path);
      managedOriginals[f.path]=incoming;
      if(fs.existsSync(target)){
        const local=fs.readFileSync(target,'utf8');
        const merged=configs.merge(f.path,local,incoming,st.managedOriginals?.[f.path]);
        if(merged===local)continue;
        const dst=path.join(backupRoot,f.path);
        fs.mkdirSync(path.dirname(dst),{recursive:true});
        fs.copyFileSync(target,dst,fs.constants.COPYFILE_EXCL);
        const tmp=target+'.update-'+require('crypto').randomUUID();
        fs.writeFileSync(tmp,merged,{flag:'wx'});
        fs.renameSync(tmp,target);
        continue;
      }
    }
    if (!fs.existsSync(target)) { toGet.push({ ...f, file: target }); continue; }
    const cur = await cache.sha1(target, verify);
    if (cur === f.sha1) continue;
    const prev = st.files[f.path];
    if (!strict.has(top) && prev && cur !== prev && prev === f.sha1) continue; // игрок сам поменял конфиг, а в сборке он не менялся
    if (!strict.has(top) && prev && cur !== prev) backup(target, f.path); // сохраняем правку игрока
    toGet.push({ ...f, file: target });
  }
  // удалённые из сборки файлы
  for (const [rel, sha] of Object.entries(st.files || {})) {
    if (newFiles[rel] || seeds[rel]) continue;
    for (const abs of [path.join(gameDir, rel), path.join(gameDir, rel) + '.disabled']) {
      if (!fs.existsSync(abs)) continue;
      const cur = await cache.sha1(abs);
      if (cur === sha) fs.rmSync(abs, { force: true }); else backup(abs, rel);
    }
  }
  // лишние моды, которых нет в сборке, убираем (чтобы не конфликтовали) — если игрок не попросил оставлять свои
  const removed = [];
  for (const d of s.keepOwnMods ? [] : strict) {
    const dir = path.join(gameDir, d);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const rel = `${d}/${name}`;
      if (!/\.jar(\.disabled)?$/i.test(name)) continue;
      const base = rel.replace(/\.disabled$/i, '');
      if (newFiles[base]) continue;
      const dst = path.join(gameDir, '.villagers', 'removed-mods', name);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.rmSync(dst, { force: true });
      fs.renameSync(path.join(dir, name), dst);
      removed.push(name);
    }
  }
  cache.save();
  if(stage){
    for(const f of toGet){
      const src=path.join(stage,f.path);
      if(!fs.existsSync(src) && fs.existsSync(f.file) && await netu.fileOk(f.file,f.sha1,f.size)) continue;
      fs.mkdirSync(path.dirname(f.file),{recursive:true});
      fs.renameSync(src,f.file);
    }
  } else if (toGet.length) {
    // ранние выпуски: адреса в манифесте меняются на подписанные ссылки хранилища (на час)
    const items = await early.resolveDecrypt(toGet.map((f) => ({ url: f.url, file: f.file, sha1: f.sha1, size: f.size, name: f.path, enc: f.enc })));
    await netu.downloadAll(items, {
      threads: s.downloadThreads || 8,
      onProgress: (p) => progress({ stage: 'pack', text: `Скачиваю сборку: ${p.files}/${p.filesTotal}`, bytes: p.bytes, total: p.total })
    });
  }
  try { fixOwnShaders(gameDir, newFiles, backup); } catch (e) { console.error('shaders fix', e); }
  writeState(gameDir, { version: manifest.version, tag: manifest.tag, date: manifest.date, files: newFiles, seeds: Object.keys(seeds),managedOriginals });
  return { downloaded: toGet.length, removed };
}

// Шейдеры сборки (ItsNotYourSpace-Shaders*.zip): config/iris.properties у игрока личный (его не перезаписываем), и в нём мог
// остаться выбор старой версии пака (…-Shaders-2.9.zip) — тогда Iris пишет «пак не годится» и играет без шейдеров.
// Если выбран наш пак, но не тот, что сейчас в сборке, — переключаем на актуальный, старые копии нашего пака убираем в резерв.
// Чужие паки игрока (Complementary и т.п.) и его выбор не трогаем.
function fixOwnShaders(gameDir, newFiles, backup) {
  const OWN = /^ItsNotYourSpace-Shaders.*\.zip$/i;
  const current = Object.keys(newFiles).map((r) => r.split('/')).filter((p) => p.length === 2 && p[0] === 'shaderpacks' && OWN.test(p[1])).map((p) => p[1]);
  if (!current.length) return;
  const want = current[0];
  const dir = path.join(gameDir, 'shaderpacks');
  if (fs.existsSync(dir)) for (const name of fs.readdirSync(dir)) {
    if (OWN.test(name) && !current.includes(name)) { try { backup(path.join(dir, name), 'shaderpacks/' + name); } catch (_) {} }
  }
  const props = path.join(gameDir, 'config', 'iris.properties');
  if (!fs.existsSync(props)) return;
  const txt = fs.readFileSync(props, 'utf8');
  const m = /^shaderPack=(.*)$/m.exec(txt);
  if (!m) return;
  const sel = m[1].trim();
  if (!OWN.test(sel) || current.includes(sel)) return;
  fs.writeFileSync(props, txt.replace(/^shaderPack=.*$/m, 'shaderPack=' + want), 'utf8');
}

// ---------- автор: локальные изменения и публикация ----------
async function localChanges(progress) {
  const s = store.get();
  const files = await scanSource(s.authorSourceDir, progress);
  let manifest = null;
  try { manifest = await latestManifest(); } catch (_) {}
  // если есть ранний выпуск новее — сравниваем с ним (это то, что у поддержавших)
  try {
    const top = (await authorEarlyReleases()).filter((r) => !r.hidden).sort((a, b) => b.version - a.version)[0];
    if (top && (!manifest || top.version > (manifest.version || 0))) manifest = (await authorEarlyManifest(top.tag)) || manifest;
  } catch (_) {}
  const prev = new Map(((manifest && manifest.files) || []).map((f) => [f.path, f]));
  const cur = new Map(files.map((f) => [f.path, f]));
  const added = []; const changed = []; const removed = [];
  for (const f of files) {
    const p = prev.get(f.path);
    if (!p) added.push(f); else if (p.sha1 !== f.sha1 || !!p.seed !== !!f.seed) changed.push(f);
  }
  for (const [p, f] of prev) if (!cur.has(p)) removed.push(f);
  const upload=store.get().sky?require('./sky-files.cjs').estimate(files,manifest):null;
  return { manifest, files, added, changed, removed, upload, totalSize: files.reduce((a, f) => a + f.size, 0), topLevel: topLevelSummary(s.authorSourceDir, files), packMode: s.packMode || 'full' };
}

function safeAssetName(sha1, rel) {
  const base = path.posix.basename(rel).replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80);
  return `${sha1.slice(0, 10)}-${base || 'file'}`;
}

async function modrinthLookup(hashes) {
  if (!hashes.length) return {};
  try {
    const res = await netu.fetchRaw('https://api.modrinth.com/v2/version_files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hashes, algorithm: 'sha1' })
    });
    if (!res.ok) return {};
    const data = await res.json();
    const out = {};
    for (const [h, v] of Object.entries(data)) {
      const f = (v.files || []).find((x) => x.hashes && x.hashes.sha1 === h);
      if (f) out[h] = { url: f.url, project: v.project_id };
    }
    return out;
  } catch (_) {
    return {};
  }
}

async function publish({ title, text, noNews, early: isEarly, freeAt, replaceTag }, progress) {
  title = (title || '').trim() || 'Обновление';
  const s = store.get();
  const token = store.getSecret('githubToken');
  if (!token) throw new Error('Добавь токен GitHub в разделе «Автор»');
  if(s.local||!s.authorMode) throw Error('Только автор сборки');
  await checkToken(token);
  if(s.sky) {
    const archive='kokkas56/NotYourSpace-pack';
    const connect=require('./archive.cjs').connect;
    const priv=await connect(),pub=await connect('kokkas56/NotYourSpace-delivery');
    return sky.publish({title,text},s,token,progress,
      (m,u,...a)=>(u.startsWith('/repos/'+archive)?priv:pub).api(m,u,...a),
      (n,...a)=>(n===archive?priv:pub).upload(n,...a),scanSource);
  }
  const R = repo();
  // файлы ранних выпусков (зашифрованные, метки early-N): бесплатные их не откроют
  const isEarlyFile = (p) => !!(p && (p.enc || (p.url && p.url.includes('/releases/download/early-'))));
  progress({ stage: 'publish', text: 'Сравниваю с опубликованной сборкой…', indeterminate: true });
  const ch = await localChanges(progress);
  let prevManifest = ch.manifest;
  let earlyRels = [];
  {
    try {
      earlyRels = await authorEarlyReleases();
      const top = earlyRels.filter((r) => !r.hidden).sort((x, y) => y.version - x.version)[0];
      if (top && (!prevManifest || top.version > (prevManifest.version || 0))) prevManifest = (await authorEarlyManifest(top.tag)) || prevManifest;
    } catch (_) {}
  }
  // нет изменений в файлах (и в «по желанию») — новая версия не нужна: публикуем только новость,
  // чтобы у игроков не было «доступна новая сборка» и лишних скачиваний. Ранний доступ — как раньше (явный выбор).
  if (!isEarly && prevManifest && !ch.added.length && !ch.changed.length && !ch.removed.length) {
    const opt = new Set(s.authorOptional || []);
    const optChanged = (prevManifest.files || []).some((f) => !!f.optional !== opt.has(f.path));
    if (!optChanged) {
      if (noNews) throw new Error('Нечего заливать: изменений в файлах нет, а новость выключена');
      progress({ stage: 'publish', text: 'Изменений в файлах нет — публикую только новость…', indeterminate: true });
      const post = await addNewsPost({ title, text, version: prevManifest.version || 0 });
      return { newsOnly: true, version: prevManifest.version || 0, post: post.id, message: 'Изменений в файлах нет — новость опубликована без новой версии' };
    }
  }
  const prev = new Map(((prevManifest && prevManifest.files) || []).map((f) => [f.path, f]));
  let releases = [];
  try { releases = await listReleases(); } catch (_) {}
  // «Дополнить ранний выпуск»: тот же номер, тот же ключ, недостающие файлы дозаливаются, манифест заменяется
  const replacing = isEarly && replaceTag ? earlyRels.find((r) => r.tag === replaceTag && !r.hidden) : null;
  if (isEarly && replaceTag && !replacing) throw new Error('Ранний выпуск ' + replaceTag + ' не найден или уже открыт всем');
  const version = replacing ? replacing.version : Math.max(0, (prevManifest && prevManifest.version) || 0, ...releases.map((r) => r.version || 0), ...earlyRels.map((r) => r.version || 0)) + 1;
  const tag = replacing ? replacing.tag : isEarly ? `early-${version}` : `pack-${version}`;
  let earlyPrep = null;
  if (replacing) {
    const key = await early.keyFor(tag);
    if (!key) throw new Error('Нет ключа от ' + tag + ' на этом компьютере');
    earlyPrep = { key, commit: () => early.updateRelease(tag, { title: noNews ? replacing.title : title, freeAt: freeAt || replacing.freeAt || null }) };
  } else if (isEarly) earlyPrep = await early.prepareRelease(tag, version, { title: noNews ? '' : title, freeAt });

  // что нужно загрузить
  // для всех: файлы, лежащие только в раннем доступе (адрес воркера), заливаем заново — иначе бесплатные их не скачают
  const sameRel = (p) => replacing && p && p.enc === tag;
  // файлы, лежащие в выпуске, которого уже нет (удалён или закрыт старым способом), заливаем заново — иначе у игроков «Не удалось скачать»
  let liveTags = null;
  try {
    liveTags = new Set();
    for (let page = 1; page <= 10; page++) {
      const part = await gh('GET', `/repos/${R}/releases?per_page=100&page=${page}`, token);
      for (const r of part) if (!r.draft) liveTags.add(r.tag_name);
      if (part.length < 100) break;
    }
  } catch (_) { liveTags = null; }
  const ghPrefix = `https://github.com/${R}/releases/download/`.toLowerCase();
  const brokenUrl = (p) => {
    if (!liveTags || !p || !p.url || !p.url.toLowerCase().startsWith(ghPrefix)) return false;
    const t = decodeURIComponent(p.url.slice(ghPrefix.length).split('/')[0]);
    return !liveTags.has(t);
  };
  let healed = 0;
  const need = ch.files.filter((f) => { const p = prev.get(f.path); return !p || p.sha1 !== f.sha1 || !p.url || (isEarlyFile(p) && !sameRel(p)) || brokenUrl(p); });
  progress({ stage: 'publish', text: 'Ищу моды на Modrinth (их не нужно заливать)…', indeterminate: true });
  const jars = need.filter((f) => f.path.startsWith('mods/') && f.path.endsWith('.jar'));
  const mr = await modrinthLookup(jars.map((f) => f.sha1));

  const optional = new Set(s.authorOptional || []);
  const files = [];
  const uploads = [];
  const usedNames = new Set();
  for (const f of ch.files) {
    const p = prev.get(f.path);
    const entry = { path: f.path, sha1: f.sha1, size: f.size };
    if (f.seed) entry.seed = true;
    if (optional.has(f.path)) entry.optional = true;
    if (p && p.sha1 === f.sha1 && p.url && (!isEarlyFile(p) || sameRel(p)) && !brokenUrl(p)) { entry.url = p.url; if (sameRel(p)) entry.enc = tag; }
    else if (mr[f.sha1]) { entry.url = mr[f.sha1].url; entry.source = 'modrinth'; }
    else {
      if (p && p.sha1 === f.sha1 && brokenUrl(p)) healed++;
      let name = safeAssetName(f.sha1, f.path);
      while (usedNames.has(name.toLowerCase())) name = 'x' + name;
      usedNames.add(name.toLowerCase());
      entry.url = `https://github.com/${R}/releases/download/${tag}/${name}`;
      if (isEarly) entry.enc = tag;
      uploads.push({ name, abs: path.join(s.authorSourceDir, f.path), size: f.size });
    }
    files.push(entry);
  }

  let changelog = [{ version, date: new Date().toISOString(), title, text, ...(noNews ? { silent: true } : {}),
    added: ch.added.map((f) => f.path), changed: ch.changed.map((f) => f.path), removed: ch.removed.map((f) => f.path) },
  ...((prevManifest && prevManifest.changelog) || [])].slice(0, 40);
  if (replacing && changelog[1] && changelog[1].version === version) {
    // дополнение: одна запись на выпуск — изменения складываются, текст новый (если написан)
    const o = changelog[1]; const n = changelog[0];
    const u = (a, b) => [...new Set([...(a || []), ...(b || [])])];
    changelog = [{ ...o, title: noNews ? o.title : n.title, text: noNews || !n.text ? o.text : n.text, added: u(o.added, n.added), changed: u(o.changed, n.changed).filter((x) => !(o.added || []).includes(x)), removed: u(o.removed, n.removed) }, ...changelog.slice(2)];
  }

  const manifest = {
    schema: SCHEMA,
    name: 'MineVillagers',
    version,
    tag,
    date: new Date().toISOString(),
    minecraft: s.minecraftVersion,
    loader: { type: 'neoforge', version: s.neoforgeVersion },
    java: 21,
    syncDirs: s.syncDirs,
    packMode: s.packMode || 'full',
    strictDirs: s.strictDirs,
    servers: s.publishServers || [],
    changelog,
    files,
    ...(isEarly ? { early: { freeAt: freeAt || null } } : {})
  };

  progress({ stage: 'publish', text: 'Создаю выпуск на GitHub…', indeterminate: true });
  const body = `${noNews ? '' : (text || '')}${isEarly ? `\n\nfreeAt: ${freeAt || ''}` : ''}\n\n—\nДобавлено: ${ch.added.length}, изменено: ${ch.changed.length}, удалено: ${ch.removed.length}`;
  // убираем брошенные черновики (если прошлая заливка была прервана)
  try {
    const all = await gh('GET', `/repos/${R}/releases?per_page=50`, token);
    for (const r of all) if (r.draft) await gh('DELETE', `/repos/${R}/releases/${r.id}`, token).catch(() => {});
  } catch (_) {}
  const rel = replacing ? await gh('GET', `/repos/${R}/releases/tags/${tag}`, token)
    : await gh('POST', `/repos/${R}/releases`, token, { tag_name: tag, name: (isEarly ? '★ ' : '') + (noNews ? `#${version}` : `#${version} ${title}`), body: isEarly ? 'Ранний доступ (файлы зашифрованы).' : body, draft: true, prerelease: !!isEarly });
  try {
    const total = uploads.reduce((a, u) => a + u.size, 0) || 1;
    let done = 0;
    let filesDone = 0;
    let idx = 0;
    // параллельная загрузка: мелких конфигов много, по одному это очень долго
    const queue = [...uploads].sort((a, b) => b.size - a.size);
    const worker = async () => {
      while (idx < queue.length) {
        const u = queue[idx++];
        const raw = fs.readFileSync(u.abs);
        const buf = isEarly ? early.encrypt(earlyPrep.key, raw) : raw;
        let lastErr;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            await gh('POST', `https://uploads.github.com/repos/${R}/releases/${rel.id}/assets?name=${encodeURIComponent(u.name)}`, token, buf,
              { 'Content-Type': 'application/octet-stream' });
            lastErr = null;
            break;
          } catch (e) {
            lastErr = e;
            if (e.status === 422) { lastErr = null; break; } // уже загружен
            await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
          }
        }
        if (lastErr) throw lastErr;
        done += u.size;
        filesDone++;
        progress({ stage: 'publish', text: `Загружаю файлы: ${filesDone}/${queue.length}`, bytes: done, total });
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    const mbuf = Buffer.from(JSON.stringify(manifest));
    if (isEarly) {
      const oldM = (rel.assets || []).find((a) => a.name === 'manifest.enc');
      if (oldM) await gh('DELETE', `/repos/${R}/releases/assets/${oldM.id}`, token);
      await gh('POST', `https://uploads.github.com/repos/${R}/releases/${rel.id}/assets?name=manifest.enc`, token, early.encrypt(earlyPrep.key, mbuf),
        { 'Content-Type': 'application/octet-stream' });
      await earlyPrep.commit();
      await gh('PATCH', `/repos/${R}/releases/${rel.id}`, token, { draft: false, prerelease: true, make_latest: 'false' });
    } else {
      await gh('POST', `https://uploads.github.com/repos/${R}/releases/${rel.id}/assets?name=manifest.json`, token, mbuf,
        { 'Content-Type': 'application/json' });
      await gh('PATCH', `/repos/${R}/releases/${rel.id}`, token, { draft: false, make_latest: 'true' });
    }
  } catch (e) {
    if (!replacing) await gh('DELETE', `/repos/${R}/releases/${rel.id}`, token).catch(() => {});
    throw e;
  }
  // ранний выпуск: сайт и лаунчеры узнают, что поддержавшие уже играют в него (без файлов и ссылок)
  if (isEarly) { try { await early.setConfig({ latest: { version, title: noNews ? '' : title, freeAt: freeAt || null } }); } catch (_) {} }
  // новость: без новости — прячем запись; с новостью — снимаем старые пометки с этого номера (если номер повторился)
  let newsWarn = null;
  if (!isEarly) try {
    const cur = await readNews();
    const listed = cur.hidden.includes(version) || cur.deleted.includes(version) || cur.edits[version];
    if (noNews || listed) {
      await writeNews((n) => {
        n.hidden = n.hidden.filter((v) => v !== version);
        n.deleted = n.deleted.filter((v) => v !== version);
        delete n.edits[version];
        if (noNews) n.hidden.push(version);
        n.shown = (n.shown || []).filter((v) => v !== version);
      }, `Новость #${version}`);
    }
  } catch (e) { newsWarn = 'Сборка залита, но новость не удалось скрыть: ' + e.message; }
  return { version, tag, uploaded: uploads.length, healed, fromModrinth: Object.keys(mr).length, files: files.length, newsWarn };
}


// ---------- автор: ранние выпуски (зашифрованные, метки early-N в том же репозитории) ----------
async function authorEarlyReleases() {
  try { return await early.authorReleases(); } catch (_) { return []; }
}

async function authorEarlyManifest(tag) {
  try { return await early.manifest(tag); } catch (_) { return null; }
}

/**
 * «Открыть всем»: файлы раннего выпуска расшифровываются и заливаются как обычный выпуск pack-N, адреса в манифесте
 * меняются на открытые; зашифрованный выпуск удаляется. Более старые ранние открываются раньше — по порядку.
 */
async function openEarly(tag, progress = () => {}) {
  if(store.get().sky) throw Error('NotYourSpace доступна только по коду');
  const token = store.getSecret('githubToken');
  if (!token) throw new Error('Нужен токен GitHub');
  const all = await authorEarlyReleases();
  const rel = all.find((x) => x.tag === tag);
  if (!rel) throw new Error('Нет такого раннего выпуска: ' + tag);
  if (rel.hidden) return true;
  for (const older of all.filter((x) => x.version < rel.version && !x.hidden).sort((a, b) => a.version - b.version)) await openEarly(older.tag, progress);
  const key = await early.keyFor(tag);
  if (!key) throw new Error('Нет ключа от ' + tag + ' — на этом компьютере нет мастер-ключа (вставь код друга в «Ранний доступ → Мастер-ключ»)');
  const m = await early.manifest(tag);
  const pub = repo();
  const newTag = `pack-${rel.version}`;
  const er = await gh('GET', `/repos/${pub}/releases/tags/${tag}`, token);
  let pr;
  try { pr = await gh('GET', `/repos/${pub}/releases/tags/${newTag}`, token); } catch (_) {}
  const text = (m.changelog && m.changelog[0] && m.changelog[0].text) || '';
  const counts = m.changelog && m.changelog[0] ? `\n\n—\nДобавлено: ${(m.changelog[0].added || []).length}, изменено: ${(m.changelog[0].changed || []).length}, удалено: ${(m.changelog[0].removed || []).length}` : '';
  if (!pr) pr = await gh('POST', `/repos/${pub}/releases`, token, { tag_name: newTag, name: '#' + rel.version + (rel.title ? ' ' + rel.title : ''), body: text + counts, draft: true });
  const have = new Set((pr.assets || []).map((a) => a.name));
  const assets = new Map((er.assets || []).map((a) => [a.name, a]));
  const mine = m.files.filter((f) => f.enc === tag);
  let n = 0;
  for (const f of m.files) {
    if (f.enc !== tag) continue;
    const name = decodeURIComponent(f.url.split('/').pop());
    if (!have.has(name)) {
      const a = assets.get(name);
      if (!a) throw new Error('В раннем выпуске нет файла ' + name);
      const res = await netu.fetchRaw(a.browser_download_url);
      if (!res.ok) throw new Error('Не скачался ' + name + ': HTTP ' + res.status);
      const plain = early.decrypt(key, Buffer.from(await res.arrayBuffer()));
      await gh('POST', `https://uploads.github.com/repos/${pub}/releases/${pr.id}/assets?name=${encodeURIComponent(name)}`, token, plain, { 'Content-Type': 'application/octet-stream' });
      have.add(name);
    }
    f.url = `https://github.com/${pub}/releases/download/${newTag}/${name}`;
    delete f.enc;
    progress({ stage: 'publish', text: `Открываю #${rel.version} для всех: ${++n}/${mine.length}`, bytes: n, total: mine.length || 1 });
  }
  m.tag = newTag;
  delete m.early;
  const old = (pr.assets || []).find((a) => a.name === 'manifest.json');
  if (old) await gh('DELETE', `/repos/${pub}/releases/assets/${old.id}`, token).catch(() => {});
  await gh('POST', `https://uploads.github.com/repos/${pub}/releases/${pr.id}/assets?name=manifest.json`, token, Buffer.from(JSON.stringify(m)), { 'Content-Type': 'application/json' });
  // (выпуск мог остаться «хранилищем» после закрытия в ранний доступ — снова обычная открытая версия)
  await gh('PATCH', `/repos/${pub}/releases/${pr.id}`, token, { draft: false, prerelease: false, make_latest: 'true', name: '#' + rel.version + (rel.title ? ' ' + rel.title : ''), body: text + counts });
  // зашифрованный выпуск больше не нужен: те, у кого он стоит, обновятся на открытый
  await early.updateRelease(tag, { opened: true });
  await gh('DELETE', `/repos/${pub}/releases/${er.id}`, token).catch(() => {});
  await gh('DELETE', `/repos/${pub}/git/refs/tags/${encodeURIComponent(tag)}`, token).catch(() => {});
  try { const c = await early.config(true); if (c.latest && c.latest.version <= rel.version) await early.setConfig({ latest: null }); } catch (_) {}
  return true;
}

/** Автор: уже открытый выпуск pack-N → снова ранний доступ (early-N, файлы этого выпуска зашифрованы).
 *  У кого версия уже скачана — играют дальше; скачать её смогут только с кодом. Обратное — openEarly. */
async function closeToEarly(tag, progress = () => {}) {
  if(store.get().sky) throw Error('NotYourSpace доступна только по коду');
  const token = needToken();
  const pub = repo();
  const pr = await gh('GET', `/repos/${pub}/releases/tags/${tag}`, token);
  const m = await manifestByTag(tag);
  const version = m.version;
  const newTag = `early-${version}`;
  let er = null;
  await dropDrafts(pub, newTag, token);
  try { er = await gh('GET', `/repos/${pub}/releases/tags/${newTag}`, token); } catch (_) {}
  if (er) throw new Error('Ранний выпуск ' + newTag + ' уже есть');
  const title = String(pr.name || '').replace(/^#\d+\s*/, '');
  const prep = await early.prepareRelease(newTag, version, { title, freeAt: null });
  er = await gh('POST', `/repos/${pub}/releases`, token, { tag_name: newTag, name: '★ #' + version + (title ? ' ' + title : ''), body: 'Ранний доступ (файлы зашифрованы).', draft: true, prerelease: true });
  try {
    const assets = new Map((pr.assets || []).map((a) => [a.name, a]));
    const mine = m.files.filter((f) => f.url && f.url.includes(`/releases/download/${tag}/`));
    let n = 0;
    for (const f of mine) {
      const name = decodeURIComponent(f.url.split('/').pop());
      const a = assets.get(name);
      if (!a) throw new Error('В выпуске нет файла ' + name);
      progress({ stage: 'publish', text: `Закрываю #${version}: ${name} (${n + 1}/${mine.length})`, bytes: n, total: mine.length || 1 });
      let plain;
      try { plain = await fetchAsset(a.browser_download_url); } catch (e) { throw new Error('Не скачался ' + name + ': ' + e.message); }
      const enc = early.encrypt(prep.key, plain);
      await uploadAsset(pub, er, name, enc, token);
      f.url = `https://github.com/${pub}/releases/download/${newTag}/${name}`;
      f.enc = newTag;
      progress({ stage: 'publish', text: `Закрываю #${version}: ${++n}/${mine.length}`, bytes: n, total: mine.length || 1 });
    }
    m.tag = newTag;
    m.early = { freeAt: null };
    await gh('POST', `https://uploads.github.com/repos/${pub}/releases/${er.id}/assets?name=manifest.enc`, token, early.encrypt(prep.key, Buffer.from(JSON.stringify(m))), { 'Content-Type': 'application/octet-stream' });
    await prep.commit();
    await gh('PATCH', `/repos/${pub}/releases/${er.id}`, token, { draft: false, prerelease: true, make_latest: 'false' });
  } catch (e) {
    await gh('DELETE', `/repos/${pub}/releases/${er.id}`, token).catch(() => {});
    await dropDrafts(pub, newTag, token);
    throw new Error('Закрыть #' + version + ' в ранний доступ не вышло: ' + e.message + '. Открытая версия не тронута — можно попробовать ещё раз.');
  }
  // открытый выпуск НЕ удаляем: более новые версии берут из него неизменённые файлы (иначе у игроков «Не удалось скачать»).
  // Убираем только его манифест — версия пропадает из списка и не скачивается, файлы остаются хранилищем.
  const om = (pr.assets || []).find((a) => a.name === 'manifest.json');
  if (om) await gh('DELETE', `/repos/${pub}/releases/assets/${om.id}`, token).catch(() => {});
  await gh('PATCH', `/repos/${pub}/releases/${pr.id}`, token, { prerelease: true, make_latest: 'false', name: '(закрыт, файлы для других версий) #' + version, body: 'Эта версия закрыта в ранний доступ (' + newTag + '). Файлы оставлены: их используют более новые версии.' }).catch(() => {});
  try { const c = await early.config(true); if (!c.latest || c.latest.version < version) await early.setConfig({ latest: { version, title, freeAt: null } }); } catch (_) {}
  return newTag;
}

/** Автор: открыть всем ранние выпуски, чья дата наступила (при запуске лаунчера автора). */
async function openDue(progress) {
  if(store.get().sky) return [];
  if (!store.get().authorMode || !store.getSecret('githubToken') || !early.masters().length) return [];
  const today = new Date().toISOString().slice(0, 10);
  const due = (await authorEarlyReleases()).filter((r) => !r.hidden && r.freeAt && r.freeAt <= today).sort((a, b) => a.version - b.version);
  const done = [];
  for (const r of due) { await openEarly(r.tag, progress); done.push(r.tag); }
  return done;
}

async function setEarlyFreeAt(tag, freeAt) {
  if(store.get().sky) throw Error('NotYourSpace доступна только по коду');
  await early.updateRelease(tag, { freeAt: freeAt || null });
  try { const c = await early.config(true); const r = (await authorEarlyReleases()).find((x) => x.tag === tag); if (c.latest && r && c.latest.version === r.version) await early.setConfig({ latest: { ...c.latest, freeAt: freeAt || null } }); } catch (_) {}
  return true;
}

async function deleteEarly(tag) {
  if(store.get().sky){
    const releases=(await early.keys(true)).releases;
    if(!releases[tag])throw Error('Не удалось проверить список выпусков. Удаление отменено.');
    const dependent=Object.values(releases).find(r=>r.sources?.includes(tag));
    if(dependent)throw Error('Этот выпуск содержит файлы для №'+dependent.version+'. Удаление сломает установку.');
  }
  const token = store.getSecret('githubToken');
  try {
    const er = await gh('GET', `/repos/${repo()}/releases/tags/${tag}`, token);
    await gh('DELETE', `/repos/${repo()}/releases/${er.id}`, token);
  } catch (_) {}
  await gh('DELETE', `/repos/${repo()}/git/refs/tags/${encodeURIComponent(tag)}`, token).catch(() => {});
  await early.removeRelease(tag);
  return true;
}

// ---------- новости: news.json в репозитории сборки (скрыть / удалить / исправить) ----------
function normNews(n) {
  n = n && typeof n === 'object' ? n : {};
  return {
    hidden: Array.isArray(n.hidden) ? n.hidden.map(Number).filter(Boolean) : [],
    deleted: Array.isArray(n.deleted) ? n.deleted.map(Number).filter(Boolean) : [],
    edits: n.edits && typeof n.edits === 'object' ? n.edits : {},
    // тихие выпуски («без новости»), которые автор всё-таки решил показать
    shown: Array.isArray(n.shown) ? n.shown.map(Number).filter(Boolean) : [],
    // новости без новой версии сборки: { id, date, title, text, version (какая сборка была), hidden?, deleted? }
    posts: Array.isArray(n.posts) ? n.posts.filter((p) => p && typeof p === 'object' && p.id && (p.title || p.text)) : []
  };
}
// новость без новой версии: запись в news.json (сборка и манифест не меняются)
async function addNewsPost({ title, text, version }) {
  const post = { id: 'p' + Date.now().toString(36), date: new Date().toISOString(), title: String(title || '').trim() || 'Новость', text: String(text || '').trim(), version: Number(version) || 0 };
  await writeNews((n) => { n.posts.push(post); }, 'Новость: ' + post.title);
  return post;
}
const byDate = (a, b) => String(b.date || '').localeCompare(String(a.date || ''));
const postItem = (p) => ({ post: p.id, version: p.version, date: p.date, title: p.title, text: p.text });
async function readNews() {
  const token = store.getSecret('githubToken');
  try {
    const d = await gh('GET', `/repos/${repo()}/contents/news.json?raw=1&_=${Date.now()}`, token, null, { Accept: 'application/vnd.github.raw+json', 'Cache-Control': 'no-cache' });
    return normNews(typeof d === 'string' ? JSON.parse(d) : d);
  } catch (e) {
    if (e.status === 404) return normNews(null);
    // лимит API — пробуем «сырой» файл
    try {
      const res = await netu.fetchRaw(`https://raw.githubusercontent.com/${repo()}/HEAD/news.json`);
      if (res.status === 404) return normNews(null);
      if (res.ok) return normNews(await res.json());
    } catch (_) {}
    return normNews(null);
  }
}
async function writeNews(mutate, message) {
  const token = needToken();
  let sha;
  let cur = null;
  // свежий ответ без кэша (иначе Electron может отдать закэшированный «сырой» файл без sha)
  const nc = () => `_=${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
  try {
    const d = await gh('GET', `/repos/${repo()}/contents/news.json?${nc()}`, token, null, { 'Cache-Control': 'no-cache', Accept: 'application/vnd.github+json' });
    if (d && d.sha) {
      sha = d.sha;
      cur = JSON.parse(Buffer.from(d.content || '', 'base64').toString('utf8') || '{}');
    } else {
      // запасной путь: sha из списка файлов, содержимое из blob
      const list = await gh('GET', `/repos/${repo()}/contents/?${nc()}`, token, null, { 'Cache-Control': 'no-cache' });
      const f = Array.isArray(list) && list.find((x) => x.name === 'news.json');
      if (f) {
        sha = f.sha;
        const b = await gh('GET', `/repos/${repo()}/git/blobs/${f.sha}`, token);
        cur = JSON.parse(Buffer.from(b.content || '', 'base64').toString('utf8') || '{}');
      }
    }
  } catch (e) { if (e.status !== 404) throw e; }
  const n = normNews(cur);
  mutate(n);
  n.hidden = [...new Set(n.hidden)].sort((a, b) => a - b);
  n.deleted = [...new Set(n.deleted)].sort((a, b) => a - b);
  const content = Buffer.from(JSON.stringify(n, null, 2) + '\n').toString('base64');
  await gh('PUT', `/repos/${repo()}/contents/news.json`, token, { message: message || 'Новости', content, ...(sha ? { sha } : {}) });
  return n;
}
// тихий выпуск: залит «без новости» (новые — с пометкой silent; старые — без текста и с заголовком по умолчанию)
function isSilent(c, n) {
  if (!c || n.shown.includes(c.version) || n.edits[c.version]) return false;
  return !!c.silent || (!String(c.text || '').trim() && String(c.title || '').trim() === 'Обновление');
}
// для игроков: убрать скрытые/удалённые/тихие, подставить исправленный текст
function applyNews(changelog, n) {
  const list = (changelog || [])
    .filter((c) => !n.hidden.includes(c.version) && !n.deleted.includes(c.version) && !isSilent(c, n))
    .map((c) => (n.edits[c.version] ? { ...c, ...n.edits[c.version] } : c));
  const posts = (n.posts || []).filter((p) => !p.hidden && !p.deleted).map(postItem);
  return posts.length ? [...list, ...posts].sort(byDate) : list;
}
// для автора: все записи с пометками
async function authorNews() {
  // та же сборка, что видит автор на главной (с ранним доступом — она новее публичной)
  let m = null;
  try { m = await chosenManifest(); } catch (_) {}
  if (!m) { try { m = await latestManifest(); } catch (_) {} }
  const n = await readNews();
  const list = ((m && m.changelog) || []).map((c) => ({ ...c, ...(n.edits[c.version] || {}), edited: !!n.edits[c.version],
    hidden: n.hidden.includes(c.version) || isSilent(c, n), silent: isSilent(c, n), deleted: n.deleted.includes(c.version) }));
  const posts = (n.posts || []).map((p) => ({ ...postItem(p), hidden: !!p.hidden, deleted: !!p.deleted }));
  return posts.length ? [...list, ...posts].sort(byDate) : list;
}
async function setNews({ version, post, hidden, deleted, title, text, restoreAll }) {
  version = Number(version);
  await writeNews((n) => {
    if (restoreAll) { n.deleted = []; n.posts.forEach((p) => { delete p.deleted; }); return; }
    if (post) {
      const p = n.posts.find((x) => x.id === post);
      if (!p) throw new Error('Новость не найдена — обнови список');
      if (hidden != null) p.hidden = !!hidden;
      if (deleted != null) p.deleted = !!deleted;
      if (title != null) p.title = title;
      if (text != null) p.text = text;
      return;
    }
    if (hidden != null) {
      n.hidden = n.hidden.filter((v) => v !== version);
      n.shown = n.shown.filter((v) => v !== version);
      if (hidden) n.hidden.push(version); else n.shown.push(version);
    }
    if (deleted != null) { n.deleted = n.deleted.filter((v) => v !== version); if (deleted) n.deleted.push(version); }
    if (title != null || text != null) n.edits[version] = { ...(n.edits[version] || {}), ...(title != null ? { title } : {}), ...(text != null ? { text } : {}) };
  }, `Новости: ${post ? 'новость' : '#' + (version || 'все')}`);
  return true;
}

// ---------- каталог серверов: servers.json в репозитории сборки (ведёт автор, видят все) ----------
function normCatalog(c) {
  const list = c && Array.isArray(c.servers) ? c.servers : [];
  return {
    servers: list.filter((x) => x && x.key && x.id).map((x) => ({
      id: String(x.id), key: String(x.key), name: String(x.name || 'Сервер').slice(0, 48), desc: String(x.desc || '').slice(0, 1200),
      image: x.image ? String(x.image).slice(0, 400) : '', tags: Array.isArray(x.tags) ? x.tags.map(String).slice(0, 6) : [],
      ad: !!x.ad, order: Number(x.order) || 0, owner: x.owner ? String(x.owner).slice(0, 32) : '', hidden: !!x.hidden, addedAt: Number(x.addedAt) || 0
    }))
  };
}
async function readCatalog() {
  const token = store.getSecret('githubToken');
  try {
    const d = await gh('GET', `/repos/${repo()}/contents/servers.json?raw=1&_=${Date.now()}`, token, null, { Accept: 'application/vnd.github.raw+json', 'Cache-Control': 'no-cache' });
    return normCatalog(typeof d === 'string' ? JSON.parse(d) : d);
  } catch (e) {
    if (e.status === 404) return normCatalog(null);
    try {
      const res = await netu.fetchRaw(`https://raw.githubusercontent.com/${repo()}/HEAD/servers.json?_=${Date.now()}`);
      if (res.status === 404) return normCatalog(null);
      if (res.ok) return normCatalog(await res.json());
    } catch (_) {}
    return normCatalog(null);
  }
}
async function writeCatalog(mutate, message) {
  const token = needToken();
  let sha; let cur = null;
  try {
    const d = await gh('GET', `/repos/${repo()}/contents/servers.json?_=${Date.now()}`, token, null, { 'Cache-Control': 'no-cache', Accept: 'application/vnd.github+json' });
    if (d && d.sha) { sha = d.sha; cur = JSON.parse(Buffer.from(d.content || '', 'base64').toString('utf8') || '{}'); }
  } catch (e) { if (e.status !== 404) throw e; }
  const c = normCatalog(cur);
  mutate(c);
  const out = normCatalog(c);
  const content = Buffer.from(JSON.stringify(out, null, 2) + '\n').toString('base64');
  await gh('PUT', `/repos/${repo()}/contents/servers.json`, token, { message: message || 'Сервера', content, ...(sha ? { sha } : {}) });
  return out;
}

async function makeLatest(releaseId) {
  const token = store.getSecret('githubToken');
  if (!token) throw new Error('Нужен токен GitHub');
  await gh('PATCH', `/repos/${repo()}/releases/${releaseId}`, token, { make_latest: 'true' });
}

// ---------- автор: выпуски для всех ----------
function needToken() {
  const token = store.getSecret('githubToken');
  if (!token) throw new Error('Нужен токен GitHub (раздел «Автор»)');
  return token;
}
// удалить выпуск совсем (и его метку); у игроков он пропадёт из списка версий
async function deleteRelease(releaseId) {
  const token = needToken();
  const r = await gh('GET', `/repos/${repo()}/releases/${releaseId}`, token);
  await gh('DELETE', `/repos/${repo()}/releases/${releaseId}`, token);
  await gh('DELETE', `/repos/${repo()}/git/refs/tags/${encodeURIComponent(r.tag_name)}`, token).catch(() => {});
  return true;
}
// скрыть у игроков (не удаляя): выпуск становится «предварительным» — его нет в выборе версий и он не бывает «у всех»
async function hideRelease(releaseId, hidden) {
  const token = needToken();
  await gh('PATCH', `/repos/${repo()}/releases/${releaseId}`, token, hidden ? { prerelease: true, make_latest: 'false' } : { prerelease: false });
  return true;
}
async function renameRelease(releaseId, name, body) {
  const token = needToken();
  const patch = {};
  if (name != null) patch.name = name;
  if (body != null) patch.body = body;
  await gh('PATCH', `/repos/${repo()}/releases/${releaseId}`, token, patch);
  return true;
}

async function checkToken(token) {
  if((await gh('GET','/user',token)).login!=='kokkas56') throw Error('Публикация разрешена только kokkas56');
  const r = await gh('GET', `/repos/${repo()}`, token);
  if (!r.permissions || !r.permissions.push) throw new Error('У токена нет права записи в ' + repo());
  return { ok: true, repo: r.full_name };
}

module.exports = { closeToEarly, readCatalog, writeCatalog, chosenManifest, authorEarlyReleases, openEarly, openDue, setEarlyFreeAt, deleteEarly, readNews, applyNews, authorNews, setNews, latestManifest, manifestByTag, listReleases, sync, localChanges, publish, makeLatest, deleteRelease, hideRelease, renameRelease, checkToken, readState, isAuthorHome, scanSource };
