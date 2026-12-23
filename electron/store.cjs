// Настройки лаунчера и защищённое хранилище токенов.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { app, safeStorage } = require('electron');

const DATA_DIR = app.getPath('userData');
const portableRoot = require('./portable.cjs');
const portableGame = portableRoot && path.join(portableRoot, 'MineVillagers');
const RUNTIME_DIR = path.join(DATA_DIR, 'runtime');
fs.mkdirSync(DATA_DIR, { recursive: true });


const SECRETS_FILE = path.join(DATA_DIR, 'secrets.bin');

const totalMb = Math.floor(os.totalmem() / 1024 / 1024);

const DEFAULTS = {
  ...(portableRoot ? {portableRoot} : {}),
  language: 'ru',
  gameDir: portableGame || (process.platform === 'win32' ? 'C:\\Games\\MineVillagers' : path.join(os.homedir(), process.platform === 'darwin' ? 'Library/Application Support/MineVillagers' : '.minevillagers')),
  memoryMaxMb: Math.min(8192, Math.max(3072, Math.floor(totalMb * 0.5 / 512) * 512)),
  memoryMinMb: 1024,
  width: 1600,
  height: 900,
  fullscreen: false,
  windowMode: 'borderless', // borderless | exclusive (когда fullscreen)
  javaMode: 'auto', // auto | custom
  javaPath: '',
  jvmArgs: '-XX:+UseG1GC -XX:+UnlockExperimentalVMOptions -XX:G1NewSizePercent=20 -XX:G1ReservePercent=20 -XX:MaxGCPauseMillis=50 -XX:G1HeapRegionSize=32M',
  gameArgs: '',
  afterLaunch: 'minimize', // minimize | hide | keep | close
  showConsole: false,
  autoUpdatePack: true,
  customSplash: true, // свой тёмный экран загрузки MineVillagers
  lastPackDir: null, // куда сборка скачана в последний раз (чтобы заметить переименованную папку)
  keepOwnMods: false, // не убирать из mods моды, которых нет в сборке (свои)
  pinnedPackVersion: null, // null = всегда последняя
  pinnedEarly: false, // закреплённая версия — из раннего доступа
  useEarly: true, // получать ранние версии, если есть доступ
  bgScene: 'random', // фон: random | village | id мини-игры (каждая игра — ещё и живой фон)
  musicOn: true, // тихая музыка в лаунчере
  musicVol: 0.25,
  sfxVol: 0.35, // звуки мини-игр
  gameBest: {},
  gameProfiles: {},
  hostServer: {}, // «Мой сервер»: имя, описание, мир, игроки, адрес Radmin (секрет ключа и пароль — в зашифрованных секретах)
  friendServers: [], // ключи серверов друзей (видны только тебе)
  // «Друзья» (electron/friends.cjs), всё по нику: { ник: {friends, out, inc, blocked} }, настройки (скрыть статус, о себе, витрина), уведомления.
  // Ключи установки для подписей — в зашифрованных секретах (friends:identity)
  friendBooks: {},
  friendPrefs: {},
  friendNotes: {},
  hostingActive: false, // прогресс мини-игр и награды по никам: { ник: { games, rewards, equip } } // лучшие результаты мини-игр
  gameShareScores: true, // отправлять рекорды в общую таблицу
  disabledOptional: [],
  downloadThreads: 8,
  // Публичный репозиторий сборки (откуда качают все)
  packRepo: 'kokkas56/MineVillagers-pack',
  // Режим автора
  authorMode: false,
  authorSourceDir: portableGame || 'C:\\Games\\MINEVILLAGERS',
  studioPort: 47311, // «Студия»: порт живой связи с игрой (режим разработчика Kokk Story)
  studioBounds: null, // окно «Студия Кокка»: где стояло и какого размера
  studioPops: {}, // отдельные окна редакторов Студии
  syncDirs: ['mods', 'config', 'defaultconfigs', 'resourcepacks', 'shaderpacks', 'kubejs'],
  // full — в сборку уходит вся папка игры, кроме личного (packExclude); dirs — только папки syncDirs (старый режим)
  earlyWindowOff: false, // игра падала при создании окна с ранним окном NeoForge — запускаем без него
  packMode: 'full',
  packExclude: [
    // исходники и личные папки автора
    'Исходники/', 'Claude outputs/', 'villagerskokk/', '*-сборки/', 'mods-backup*/', 'mods_old*/', '.git/', '.gitignore', '.gitattributes', '*.cmd', 'README.md',
    // миры, скрины, логи и прочее личное
    'saves/', 'screenshots/', 'logs/', 'crash-reports/', 'debug/', 'backups/', 'downloads/', 'replay_recordings/', 'journeymap/data/', 'XaeroWorldMap/', 'XaeroWaypoints/',
    'skinkokk/', 'command_history.txt', 'servers.dat', 'servers.dat_old', 'servers.dat.bak', 'emi.json', 'ponders_watched.json', 'hs_err_pid*.log',
    // это лаунчер ставит сам (Minecraft, NeoForge, Java) или игра пересоздаёт
    'versions/', 'libraries/', 'assets/', 'runtime/', 'natives/', '.mixin.out/', '.sable/', 'dynamic-data-pack-cache/', 'dynamic-resource-pack-cache/',
    'server-resource-packs/', '.cache/', '.villagers/', 'server/', 'kokkstory-videos/', '.fabric/', 'distant_horizons_server_data/', 'Distant_Horizons_server_data/',
    '.replay_cache/', 'ffmpeg*/', 'studio/undo/', '.trash/', 'schematics/uploaded/'
  ],
  // Личные настройки (клавиши, графика): новичку кладутся настройки автора, дальше у каждого свои и не перезаписываются
  seedFiles: ['options.txt', 'optionsof.txt', 'optionsshaders.txt', 'options.amecsapi.txt', 'config/fzzy_config/keybinds.toml',
    'config/sodium-options.json', 'config/embeddium-options.json', 'config/rubidium-options.json', 'config/iris.properties', 'config/oculus.properties',
    'config/DistantHorizons.toml', 'config/betterfpsdist.json', 'config/bobby.toml'],
  strictDirs: ['mods'],
  ignore: [
    'desktop.ini', 'Thumbs.db', '*.bak', '*.tmp', '*.log', '*.backup[0-9]',
    'config/sodium-fingerprint.json', 'shaderpacks/*.txt',
    '*launcher_profiles*.json', '*launcher_accounts*.json', '*tlauncher*profiles*.json', '*tlauncher*accounts*.json',
    'usercache.json', 'usernamecache.json', 'config/ias.json', 'config/ias/**', 'config/accountswitcher/**',
    'config/fzzy_config/keybinds.toml',
    'config/sodium-options.json', 'config/embeddium-options.json', 'config/embeddium++.toml', 'config/rubidium-options.json',
    'config/betterfpsdist.json', 'config/DistantHorizons.toml', 'config/bobby.toml', 'config/iris.properties', 'config/oculus.properties',
    'config/fancymenu/user_variables.db', 'config/voicechat/username-cache.json', 'config/sounds/chat.json', 'config/fml.toml',
    'kubejs/fenix_dump/**', 'kubejs/exported/**', 'kubejs/fenix_night_spawn_status.json',
    'config/skinkokk-client.toml', 'config/skinkokk-character-client.toml', 'server/**',
    'kokkstory-videos/**' // записанные в Студии видео сцен: игрокам уезжают только отмеченные, через config/kokkstory/studio/<проект>/videos
  ],
  // Версии игры, которые ставятся, пока сборка не опубликована
  minecraftVersion: '1.21.1',
  neoforgeVersion: '21.1.250',
  servers: [],
  selectedAccount: null,
  accounts: [], // {id, type: 'ely'|'offline', name, uuid}
  theme: 'auto', // auto | day | night | evening
  animations: true,
  sounds: true,
  // Игра с друзьями: свой туннель (комната = имя + пароль)
  roomName: '',
  rooms: [], // сохранённые комнаты {id, role: host|guest, name, mode}
  activeRoom: null,
  tunnelBrokers: ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt', 'wss://test.mosquitto.org:8081/mqtt'],
  stunServers: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478', 'stun:stun1.l.google.com:19302',
    'stun:stun.sipnet.ru:3478', 'stun:stun.nextcloud.com:443', 'stun:stun.voipgate.com:3478', 'stun:stun.ekiga.net:3478', 'stun:stun.stunprotocol.org:3478'],
  turnServers: [], // {urls, username, credential} — если напрямую не соединяется
  tunnelLocalPort: 25565,
  // Ретранслятор для друзей (по желанию: тратит часть исходящего интернета, только когда кто-то не соединяется напрямую)
  relayHelp: false,
  relayMaxKbps: 4000,
  // Сервер сборки в лаунчере
  serverPort: 25565,
  serverMemoryMb: 4096,
  serverMaxPlayers: 10,
  serverMotd: 'MineVillagers — сервер сборки',
  serverEulaAccepted: false,
  // какие моды сборки НЕ брать / ВСЕГДА брать на сервер (id мода, «emi*», или часть имени файла).
  // Остальное лаунчер решает сам по neoforge.mods.toml каждого мода (electron/modsides.cjs).
  serverModsAlways: [],
  serverModsNever: [],
  // настройки игры на «Моём сервере» (server.properties / ops.json / whitelist.json); пустое = как сейчас в server.properties
  serverGame: {}
};

const requests=new (require('async_hooks').AsyncLocalStorage)();
let profiles, SETTINGS_FILE, settings;
function loadProfile(){
const profiles = require('./profiles.cjs').init(DATA_DIR, DEFAULTS);
const SETTINGS_FILE = profiles.file;
let settings = { ...DEFAULTS };
try {
  if (fs.existsSync(SETTINGS_FILE)) {
    const saved = profiles.load();
    settings = { ...DEFAULTS, ...saved };
    // старый список «не брать на сервер» (по кусочку имени) → «никогда на сервер», без прежних значений по умолчанию:
    // теперь клиентские моды определяются сами (и Floating Damage Numbers больше не выкидывается с сервера)
    if (Array.isArray(saved.serverExcludeMods) && !Array.isArray(saved.serverModsNever)) {
      const OLD = ['sodium', 'iris', 'oculus', 'embeddium', 'rubidium', 'sounds-', 'entityculling', 'immediatelyfast', 'betterfpsdist',
        'notenoughanimations', 'fancymenu', 'drippyloadingscreen', 'konkrete', 'entity_model_features', 'entity_texture_features', 'continuity',
        'dynamic-fps', 'dynamicfps', 'skinlayers3d', 'kokkhud', 'floatingdamagenumbers', 'emi_loot', 'emi_ores'];
      settings.serverModsNever = saved.serverExcludeMods.map((x) => String(x).trim()).filter((x) => x && !OLD.includes(x.toLowerCase()));
    }
    delete settings.serverExcludeMods;
  } else if (!portableRoot && fs.existsSync('C:\\Games\\MINEVILLAGERS\\Исходники')) {
    // Компьютер автора: игра и исходники модов уже лежат здесь
    settings.gameDir = 'C:\\Games\\MINEVILLAGERS';
    settings.authorMode = false;
  }
} catch (e) {
  console.error('settings read failed', e);
}

// фаза 6: записи видео Студии никогда не публикуются как есть — маска и у тех, у кого список игнора уже сохранён
if (Array.isArray(settings.ignore) && !settings.ignore.includes('kokkstory-videos/**')) settings.ignore = [...settings.ignore, 'kokkstory-videos/**'];
// «Персонаж» SkinKokk: что игрок видит у других (грудь, физика) — его личные настройки, сборка их не перезаписывает
if (Array.isArray(settings.ignore) && !settings.ignore.includes('config/skinkokk-character-client.toml')) settings.ignore = [...settings.ignore, 'config/skinkokk-character-client.toml'];

settings.sky = profiles.sky;
settings.local=profiles.local;
if(profiles.local){settings.authorMode=false; profiles.validate(settings)}
else if (profiles.sky) {
  if (!fs.existsSync(SETTINGS_FILE) || settings.packRepo !== require('./profiles.cjs').repo) throw Error('Нет настроек Forge');
  profiles.validate(settings);
}
settings.profileId=profiles.current;
  return {profiles,SETTINGS_FILE,settings};
}
function activate(){
  const v=loadProfile();
  profiles=v.profiles;SETTINGS_FILE=v.SETTINGS_FILE;settings=v.settings;
  return settings;
}
activate();
function scope(fn){return requests.run(profiles,fn)}
function assertActive(){if(requests.getStore()&&requests.getStore()!==profiles)throw Error('Сборка уже сменилась')}
function save() {
  const tmp = SETTINGS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
  fs.renameSync(tmp, SETTINGS_FILE);
}

function get() { assertActive();return settings; }
function set(patch) {
  assertActive();
  const next = { ...settings, ...patch, sky: profiles.sky,local:profiles.local };
  if(profiles.local){next.authorMode=false;next.authorSourceDir=next.gameDir;next.autoUpdatePack=false}
  if (next.gameDir !== settings.gameDir || next.authorSourceDir !== settings.authorSourceDir) profiles.validate(next);
  if(next.packRepo !== settings.packRepo || next.minecraftVersion !== settings.minecraftVersion || (profiles.sky && next.neoforgeVersion !== '47.4.10')) throw Error('Версия и репозиторий задаются профилем');
  settings = next;
  save();
  return settings;
}

// --- секреты (токены Ely.by, GitHub) ---
function readSecrets() {
  try {
    if (!fs.existsSync(SECRETS_FILE)) return {};
    const buf = fs.readFileSync(SECRETS_FILE);
    try {
      const txt = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString('utf8');
      return JSON.parse(txt);
    } catch (e1) {
      // файл записан другим способом (до/после включения шифрования) — пробуем как есть, чтобы не потерять ключи и токены
      try { return JSON.parse(buf.toString('utf8')); } catch (_) {}
      try { if (safeStorage.isEncryptionAvailable()) return JSON.parse(safeStorage.decryptString(buf)); } catch (_) {}
      throw e1;
    }
  } catch (e) {
    console.error('secrets read failed', e);
    return {};
  }
}
function writeSecrets(obj) {
  const txt = JSON.stringify(obj);
  const buf = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(txt) : Buffer.from(txt, 'utf8');
  fs.writeFileSync(SECRETS_FILE, buf);
}
function getSecret(key) { return readSecrets()[key]; }
function setSecret(key, value) {
  const s = readSecrets();
  if (value === undefined || value === null) delete s[key]; else s[key] = value;
  writeSecrets(s);
}

module.exports = { activate,scope,get profiles(){return profiles;}, DATA_DIR, RUNTIME_DIR, DEFAULTS, get, set, save, getSecret, setSecret, totalMb };
