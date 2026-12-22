// Тихий пиксельный lofi прямо в лаунчере: аккорды, простая мелодия, мягкие барабаны и треск пластинки — всё синтезом
// WebAudio, без файлов. Бесконечный: прогрессии меняются, мелодия каждый раз своя. Стандартная тема — космический лоу-фай.

let ctx = null;
let master = null;
let timer = null;
let nextTime = 0;
let step = 0;
let volume = 0.25;
let playing = false;
let noiseBuf = null;

// Треки: обычный + открываемые наградами мини-игр (другой темп, лад и тембр)
const TRACKS = {
  default: { bpm: 61, scale:[0,2,4,7,9,11],root:69,lead:'sine',pad:'sine',
    progs:[[[41,48,52,55,57],[43,50,53,57,59],[40,47,50,55,59],[45,52,55,59,60]],
           [[38,45,48,52,53],[43,50,53,57,59],[36,43,47,50,52],[45,52,55,59,60]]] },
  classic: { bpm: 72, scale: [0, 2, 4, 7, 9], root: 72, lead: 'square', pad: 'triangle', progs: null },
  chains: { bpm: 64, scale: [0, 3, 5, 6, 7, 10], root: 69, lead: 'sawtooth', pad: 'triangle', progs: [[[45, 48, 52, 55], [50, 53, 57, 60], [45, 48, 52, 55], [52, 56, 59, 62]]] }, // блюз
  reeds: { bpm: 60, scale: [0, 2, 4, 7, 9, 11], root: 76, lead: 'sine', pad: 'sine', progs: [[[48, 52, 55, 59], [53, 57, 60, 64], [45, 48, 52, 55], [53, 57, 60, 62]]] }, // тихий плёс
  chase: { bpm: 92, scale: [0, 2, 3, 5, 7, 8], root: 69, lead: 'square', pad: 'sawtooth', progs: [[[45, 48, 52, 55], [41, 45, 48, 52], [43, 47, 50, 53], [40, 44, 47, 50]]] }, // погоня
  deep: { bpm: 56, scale: [0, 1, 5, 7, 8], root: 64, lead: 'triangle', pad: 'sine', progs: [[[40, 43, 47, 50], [41, 44, 48, 52], [40, 43, 47, 50], [38, 41, 45, 48]]] } // глубина
};
let track = TRACKS.default;
let STEP = 60 / track.bpm / 4; // шестнадцатая
export function setTrack(id) {
  const t = TRACKS[id] || TRACKS.default;
  if (t === track) return;
  track = t;
  STEP = 60 / t.bpm / 4;
  prog = (t.progs || PROGS)[0];
}
const PROGS = [
  [[53, 57, 60, 64], [52, 55, 59, 62], [50, 53, 57, 60], [48, 52, 55, 59]], // Fmaj7 Em7 Dm7 Cmaj7
  [[45, 48, 52, 55], [41, 45, 48, 52], [48, 52, 55, 59], [43, 47, 50, 53]], // Am7 Fmaj7 Cmaj7 G7
  [[50, 53, 57, 60], [43, 47, 50, 53], [48, 52, 55, 59], [45, 48, 52, 55]]  // Dm7 G7 Cmaj7 Am7
];
let prog = PROGS[0];
let melodyBar = [];

const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);

function noise() {
  if (noiseBuf) return noiseBuf;
  noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return noiseBuf;
}

function env(g, t, a, peak, d) {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + a);
  g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
}

function tone(type, freq, t, dur, peak, cutoff) {
  const o = ctx.createOscillator();
  const f = ctx.createBiquadFilter();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.value = freq;
  f.type = 'lowpass';
  f.frequency.value = cutoff;
  o.connect(f); f.connect(g); g.connect(master);
  env(g, t, 0.02, peak, dur);
  o.start(t);
  o.stop(t + dur + 0.1);
}

function kick(t) {
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.frequency.setValueAtTime(110, t);
  o.frequency.exponentialRampToValueAtTime(40, t + 0.18);
  o.connect(g); g.connect(master);
  env(g, t, 0.005, 0.5, 0.25);
  o.start(t); o.stop(t + 0.35);
}

function hiss(t, dur, peak, type, freq) {
  const s = ctx.createBufferSource();
  s.buffer = noise();
  const f = ctx.createBiquadFilter();
  f.type = type; f.frequency.value = freq;
  const g = ctx.createGain();
  s.connect(f); f.connect(g); g.connect(master);
  env(g, t, 0.003, peak, dur);
  s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.05);
}

function newMelody() {
  // 16 шагов: редкие ноты пентатоники над аккордом
  const root = track.root;
  const SCALE = track.scale;
  melodyBar = [];
  for (let i = 0; i < 16; i++) melodyBar.push(Math.random() < (i % 4 === 0 ? 0.45 : 0.18) ? root + SCALE[Math.floor(Math.random() * SCALE.length)] - (Math.random() < 0.3 ? 12 : 0) : null);
}

function schedule() {
  while (nextTime < ctx.currentTime + 0.15) {
    const s16 = step % 16;
    const bar = Math.floor(step / 16);
    const t = nextTime + (s16 % 2 === 1 ? STEP * 0.18 : 0); // свинг
    if (s16 === 0) {
      if (bar % 8 === 0) { const ps = track.progs || PROGS; prog = ps[Math.floor(Math.random() * ps.length)]; }
      if (bar % 2 === 0) newMelody();
      const chord = prog[bar % 4];
      for (const n of chord) tone(track.pad, hz(n), t, STEP * 15, track.pad === 'sawtooth' ? 0.025 : 0.05, 900);
      tone('sine', hz(chord[0] - 12), t, STEP * 7, 0.12, 400);
    }
    if (s16 === 8) tone('sine', hz(prog[bar % 4][0] - 12), t, STEP * 6, 0.09, 400);
    if(track===TRACKS.default){
      const chord=prog[bar%4];
      if(!s16)for(const n of chord.slice(1,4)){
        tone('sine',hz(n+12)*1.003,t,STEP*27,.018,1750);
        tone('sine',hz(n+12)*.997,t+STEP,STEP*23,.013,1650);
      }
      if([2,7,11].includes(s16)){
        const note=chord[(bar+s16)%chord.length]+24;
        tone('sine',hz(note),t,STEP*7,.020,2850);
        tone('sine',hz(note+7),t+STEP*3,STEP*8,.006,2500);
      }
      if(s16===0 && bar%2===0)kick(t);
      if(s16===12)hiss(t,.14,.018,'bandpass',1050);
    }else{
    if (s16 === 0 || s16 === 10) kick(t);
    if (s16 === 4 || s16 === 12) hiss(t, 0.12, 0.08, 'bandpass', 1800);
    if (s16 % 2 === 0) hiss(t, 0.03, s16 % 4 === 2 ? 0.035 : 0.02, 'highpass', 7000);
    }
    const m = melodyBar[s16];
    if (m && track === TRACKS.default) {
      tone('sine',hz(m+12),t+STEP*3,STEP*6,0.015,2600);
      tone('sine',hz(m),t+STEP*6,STEP*7,0.009,1600);
    }
    if (m) tone(track.lead, hz(m), t, STEP * 3, track.lead === 'sine' ? 0.05 : 0.025, 1500);
    if (track!==TRACKS.default && Math.random() < 0.06) hiss(t, 0.01, 0.015, 'highpass', 3000); // треск пластинки
    nextTime += STEP;
    step++;
  }
}

function ensure() {
  if (ctx) return;
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  master = ctx.createGain();
  const comp = ctx.createDynamicsCompressor();
  master.connect(comp);
  comp.connect(ctx.destination);
  master.gain.value = volume * 0.6;
}

export function setVolume(v) {
  volume = Math.max(0, Math.min(1, v));
  if (master) master.gain.setTargetAtTime(volume * 0.6, ctx.currentTime, 0.1);
}

export function play() {
  ensure();
  if (ctx.state === 'suspended') ctx.resume();
  if (playing) return;
  playing = true;
  nextTime = ctx.currentTime + 0.1;
  timer = setInterval(schedule, 40);
}

export function stop() {
  playing = false;
  if (timer) clearInterval(timer);
  timer = null;
}

export function isPlaying() { return playing; }

// ---------- запись трека в файл (музыка лобби в игре) ----------
// Тот же синтез, но в OfflineAudioContext: целое число 8-тактовых кругов (~2 мин), моно 16 бит. Игра (KokkHUD) играет
// этот WAV по кругу в главном меню — файл пишет главный процесс (friends:musicSave) в <папка игры>/.villagers/music.
export async function renderTrackWav(id, opts = {}) {
  const tr = TRACKS[id] || TRACKS.default;
  const rate = opts.rate || 24000;
  const step = 60 / tr.bpm / 4;
  const loopBars = 8 * Math.max(1, Math.round((opts.seconds || 120) / (step * 16 * 8)));
  const dur = loopBars * 16 * step;
  const Off = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const c = new Off(1, Math.ceil(dur * rate), rate);
  const out = c.createGain();
  const comp = c.createDynamicsCompressor();
  out.gain.value = 0.6;
  out.connect(comp); comp.connect(c.destination);
  let nb = null;
  const noiseB = () => {
    if (nb) return nb;
    nb = c.createBuffer(1, rate, rate);
    const dd = nb.getChannelData(0);
    for (let i = 0; i < dd.length; i++) dd[i] = Math.random() * 2 - 1;
    return nb;
  };
  const envO = (g, t, a, peak, d) => { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + a + d); };
  const toneO = (type, freq, t, d, peak, cutoff) => {
    const o = c.createOscillator(); const f = c.createBiquadFilter(); const g = c.createGain();
    o.type = type; o.frequency.value = freq; f.type = 'lowpass'; f.frequency.value = cutoff;
    o.connect(f); f.connect(g); g.connect(out); envO(g, t, 0.02, peak, d); o.start(t); o.stop(Math.min(dur, t + d + 0.1));
  };
  const kickO = (t) => {
    const o = c.createOscillator(); const g = c.createGain();
    o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(40, t + 0.18);
    o.connect(g); g.connect(out); envO(g, t, 0.005, 0.5, 0.25); o.start(t); o.stop(Math.min(dur, t + 0.35));
  };
  const hissO = (t, d, peak, type, freq) => {
    const sN = c.createBufferSource(); sN.buffer = noiseB(); const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq;
    const g = c.createGain(); sN.connect(f); f.connect(g); g.connect(out); envO(g, t, 0.003, peak, d); sN.start(t, Math.random() * 0.5); sN.stop(Math.min(dur, t + d + 0.05));
  };
  const progs = tr.progs || PROGS;
  let pr = progs[0];
  let mel = [];
  const newMel = () => { mel = []; for (let i = 0; i < 16; i++) mel.push(Math.random() < (i % 4 === 0 ? 0.45 : 0.18) ? tr.root + tr.scale[Math.floor(Math.random() * tr.scale.length)] - (Math.random() < 0.3 ? 12 : 0) : null); };
  const total = loopBars * 16;
  for (let st = 0; st < total; st++) {
    const s16 = st % 16, bar = Math.floor(st / 16);
    const t = st * step + (s16 % 2 === 1 ? step * 0.18 : 0);
    const last = bar === loopBars - 1; // последний такт тише к концу: стык круга без щелчка
    if (s16 === 0) {
      if (bar % 8 === 0) pr = progs[Math.floor(Math.random() * progs.length)];
      if (bar % 2 === 0) newMel();
      const chord = pr[bar % 4];
      for (const n of chord) toneO(tr.pad, hz(n), t, step * (last ? 13 : 15), tr.pad === 'sawtooth' ? 0.025 : 0.05, 900);
      toneO('sine', hz(chord[0] - 12), t, step * 7, 0.12, 400);
    }
    if (s16 === 8) toneO('sine', hz(pr[bar % 4][0] - 12), t, step * 6, 0.09, 400);
    if (s16 === 0 || s16 === 10) kickO(t);
    if (s16 === 4 || s16 === 12) hissO(t, 0.12, 0.08, 'bandpass', 1800);
    if (s16 % 2 === 0) hissO(t, 0.03, s16 % 4 === 2 ? 0.035 : 0.02, 'highpass', 7000);
    const m = mel[s16];
    if (m && !(last && s16 > 12)) toneO(tr.lead, hz(m), t, step * 3, tr.lead === 'sine' ? 0.05 : 0.025, 1500);
    if (track!==TRACKS.default && Math.random() < 0.06) hissO(t, 0.01, 0.015, 'highpass', 3000);
  }
  const buf = await c.startRendering();
  const pcm = buf.getChannelData(0);
  // мягкие края (10 мс), WAV PCM 16 бит моно
  const edge = Math.floor(rate * 0.01);
  const data = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const str = (o, x) => { for (let i = 0; i < x.length; i++) data.setUint8(o + i, x.charCodeAt(i)); };
  str(0, 'RIFF'); data.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true); data.setUint32(24, rate, true);
  data.setUint32(28, rate * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true); str(36, 'data'); data.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) {
    let v = pcm[i];
    if (i < edge) v *= i / edge; else if (i > pcm.length - edge) v *= (pcm.length - i) / edge;
    v = Math.max(-1, Math.min(1, v));
    data.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return new Uint8Array(data.buffer);
}

export const TRACK_IDS = Object.keys(TRACKS);

// ---------- звуки мини-игр (короткие и тихие) ----------
let sfxVol = 0.35;
export function setSfxVolume(v) { sfxVol = Math.max(0, Math.min(1, v)); }
export function sfx(name) {
  if (sfxVol <= 0) return;
  ensure();
  if (ctx.state === 'suspended') ctx.resume();
  const t = ctx.currentTime;
  const g = ctx.createGain();
  g.connect(ctx.destination);
  const peak = 0.12 * sfxVol;
  const blip = (type, f1, f2, dur) => {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f1, t);
    o.frequency.exponentialRampToValueAtTime(f2, t + dur);
    o.connect(g);
    env(g, t, 0.005, peak, dur);
    o.start(t); o.stop(t + dur + 0.05);
  };
  switch (name) {
    case 'jump': blip('square', 300, 600, 0.12); break;
    case 'coin': blip('square', 880, 1320, 0.1); break;
    case 'hit': blip('sawtooth', 200, 60, 0.18); break;
    case 'click': blip('triangle', 600, 500, 0.05); break;
    case 'win': blip('square', 520, 1040, 0.35); break;
    case 'lose': blip('triangle', 400, 90, 0.5); break;
    case 'splash': {
      const s = ctx.createBufferSource(); s.buffer = noise();
      const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1200;
      s.connect(f); f.connect(g); env(g, t, 0.01, peak, 0.3); s.start(t); s.stop(t + 0.4);
      break;
    }
    default: blip('triangle', 220, 200, 0.05);
  }
}
