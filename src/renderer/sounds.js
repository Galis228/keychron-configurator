// Звуки нажатий: всё синтезируется через WebAudio, без файлов (кроме «Своего звука»).
'use strict';

let ctx = null;
let master = null;
let customBuf = null;
const ac = () => {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain();
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
};

export function setVolume(v) { ac(); master.gain.value = v; }

function noise(dur) {
  const c = ac();
  const buf = c.createBuffer(1, Math.max(1, Math.floor(c.sampleRate * dur)), c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const src = c.createBufferSource();
  src.buffer = buf;
  return src;
}
function env(peak, attack, decay, at) {
  const g = ac().createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(peak, at + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay);
  g.connect(master);
  return g;
}
function tone(type, f1, f2, dur, peak = 0.5, at = ac().currentTime) {
  const o = ac().createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f1, at);
  if (f2 !== f1) o.frequency.exponentialRampToValueAtTime(f2, at + dur);
  o.connect(env(peak, 0.004, dur, at));
  o.start(at);
  o.stop(at + dur + 0.05);
}
function burst(filterType, freq, q, dur, peak = 0.6, at = ac().currentTime) {
  const n = noise(dur + 0.02);
  const f = ac().createBiquadFilter();
  f.type = filterType;
  f.frequency.value = freq;
  f.Q.value = q;
  n.connect(f);
  f.connect(env(peak, 0.002, dur, at));
  n.start(at);
}

const SCALE = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21];
const jitter = (f) => f * (0.94 + Math.random() * 0.12);

export const SOUNDS = {
  click: () => { burst('highpass', 2500, 0.7, 0.035, 0.7); },
  thock: () => { tone('sine', jitter(170), 90, 0.09, 0.7); burst('bandpass', 900, 1.2, 0.04, 0.35); },
  typewriter: (k) => {
    burst('bandpass', jitter(1800), 1.5, 0.05, 0.9);
    tone('square', 120, 80, 0.03, 0.15);
    if (k === 'enter') { const t = ac().currentTime + 0.08; tone('sine', 2093, 2093, 0.5, 0.35, t); }
  },
  bubble: () => { tone('sine', jitter(280), 900, 0.12, 0.5); },
  drop: () => { tone('sine', jitter(1400), 420, 0.1, 0.5); },
  coin: () => { const t = ac().currentTime; tone('square', 988, 988, 0.06, 0.18, t); tone('square', 1319, 1319, 0.22, 0.18, t + 0.06); },
  laser: () => { tone('sawtooth', jitter(1600), 180, 0.14, 0.22); },
  beep: () => { tone('square', jitter(660), 660, 0.05, 0.16); },
  piano: (k, i = 0) => {
    const n = SCALE[Math.abs(i) % SCALE.length] + 12 * (Math.floor(Math.abs(i) / SCALE.length) % 2);
    const f = 261.63 * 2 ** (n / 12);
    tone('triangle', f, f, 0.6, 0.45);
    tone('sine', f * 2, f * 2, 0.25, 0.1);
  },
  drum: (k) => {
    if (k === 'space' || k === 'enter') tone('sine', 140, 45, 0.25, 0.9);
    else burst('highpass', 1200, 0.6, 0.12, 0.5);
  },
  pop: () => { burst('bandpass', jitter(600), 4, 0.03, 0.9); },
  wood: () => { tone('sine', jitter(820), 700, 0.06, 0.55); burst('bandpass', 2500, 3, 0.015, 0.3); },
  custom: () => {
    if (!customBuf) { SOUNDS.click(); return; }
    const s = ac().createBufferSource();
    s.buffer = customBuf;
    s.connect(master);
    s.start();
  },
};
export const SOUND_IDS = Object.keys(SOUNDS);

export function play(id, kind = '', i = 0) {
  try { (SOUNDS[id] || SOUNDS.click)(kind, i); } catch { /* звук не критичен */ }
}

// dataURL → AudioBuffer
export async function loadCustom(dataUrl) {
  customBuf = null;
  if (!dataUrl) return false;
  const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), (c) => c.charCodeAt(0));
  customBuf = await ac().decodeAudioData(bytes.buffer);
  return true;
}
