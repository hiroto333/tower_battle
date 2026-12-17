import { audio, type Track } from "./assets";
import type { Sound } from "./match";

// BGM は assets/audio の曲、効果音はその場で合成する
const KEY = "itoken-muted";
const BGM_KEY = "itoken-bgm-volume";
const SE_KEY = "itoken-se-volume";
const DEFAULT_BGM_VOLUME = 0.45;
const DEFAULT_SE_VOLUME = 1;

let loaded = false;
let muted = false;
let bgmVolume = DEFAULT_BGM_VOLUME;
let seVolume = DEFAULT_SE_VOLUME;
let wanted: Track | null = null;
let playing: string | null = null;
let player: HTMLAudioElement | null = null;
let ctx: AudioContext | null = null;

function clamp(v: number) {
  return Math.max(0, Math.min(1, v));
}

function readVolume(key: string, fallback: number) {
  const raw = localStorage.getItem(key);
  if (raw === null) return fallback;
  const num = Number(raw);
  return Number.isFinite(num) ? clamp(num) : fallback;
}

function ensureLoaded() {
  if (loaded || typeof localStorage === "undefined") return;
  loaded = true;
  muted = localStorage.getItem(KEY) === "1";
  bgmVolume = readVolume(BGM_KEY, DEFAULT_BGM_VOLUME);
  seVolume = readVolume(SE_KEY, DEFAULT_SE_VOLUME);
}

function sync() {
  if (!player) return;
  const src = wanted ? (audio[wanted] ?? audio.bgm) : undefined;
  player.volume = bgmVolume;
  if (!src || muted || bgmVolume <= 0 || document.hidden) {
    player.pause();
    return;
  }
  if (playing !== src) {
    player.src = src;
    playing = src;
  }
  player.play().catch(() => {});
}

/** ブラウザの制限で、最初のタップのあとでないと音を鳴らせない */
export function initSound() {
  ensureLoaded();
  player = new Audio();
  player.loop = true;
  player.volume = bgmVolume;
  const unlock = () => {
    ctx ??= new AudioContext();
    if (ctx.state !== "running") void ctx.resume();
    if (player?.paused) sync();
  };
  addEventListener("pointerup", unlock);
  addEventListener("keydown", unlock);
  document.addEventListener("visibilitychange", sync);
  return () => {
    removeEventListener("pointerup", unlock);
    removeEventListener("keydown", unlock);
    document.removeEventListener("visibilitychange", sync);
    player?.pause();
    player = null;
    playing = null;
  };
}

export const isMuted = () => {
  ensureLoaded();
  return muted;
};

export function setMuted(value: boolean) {
  ensureLoaded();
  muted = value;
  localStorage.setItem(KEY, value ? "1" : "0");
  sync();
}

export const getBgmVolume = () => {
  ensureLoaded();
  return bgmVolume;
};

export function setBgmVolume(value: number) {
  ensureLoaded();
  bgmVolume = clamp(value);
  localStorage.setItem(BGM_KEY, String(bgmVolume));
  if (bgmVolume > 0 && muted) {
    muted = false;
    localStorage.setItem(KEY, "0");
  }
  sync();
}

export const getSeVolume = () => {
  ensureLoaded();
  return seVolume;
};

export function setSeVolume(value: number) {
  ensureLoaded();
  seVolume = clamp(value);
  localStorage.setItem(SE_KEY, String(seVolume));
  if (seVolume > 0 && muted) {
    muted = false;
    localStorage.setItem(KEY, "0");
  }
}

export function playTrack(track: Track) {
  // result が用意されていなければ対戦曲を流し続ける
  if (track === "result" && !audio.result) return;
  wanted = track;
  sync();
}

function tone(from: number, to: number, at: number, length: number, type: OscillatorType, gain: number) {
  if (!ctx) return;
  const scaled = gain * seVolume;
  if (scaled <= 0.001) return;
  const t = ctx.currentTime + at;
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, t);
  osc.frequency.exponentialRampToValueAtTime(to, t + length);
  amp.gain.setValueAtTime(scaled, t);
  amp.gain.exponentialRampToValueAtTime(0.001, t + length);
  osc.connect(amp).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + length);
}

export function playSound(sound: Sound) {
  if (muted || seVolume <= 0 || ctx?.state !== "running") return;
  if (sound === "rotate") tone(520, 700, 0, 0.07, "triangle", 0.15);
  if (sound === "drop") tone(700, 220, 0, 0.22, "sine", 0.18);
  if (sound === "land") tone(150, 50, 0, 0.16, "triangle", 0.5);
  if (sound === "stamp") tone(660, 990, 0, 0.12, "sine", 0.2);
  if (sound === "gacha") [784, 988, 1319].forEach((f, i) => tone(f, f, i * 0.08, 0.25, "triangle", 0.2));
  if (sound === "win") [523, 659, 784, 1047].forEach((f, i) => tone(f, f, i * 0.12, 0.3, "triangle", 0.2));
  if (sound === "lose") [392, 330, 262].forEach((f, i) => tone(f, f * 0.94, i * 0.18, 0.35, "triangle", 0.2));
}
