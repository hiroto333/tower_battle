import { audio, type Track } from "./assets";
import type { Sound } from "./match";

// BGM は assets/audio の曲、効果音はその場で合成する
const KEY = "itoken-muted";
let muted = false;
let wanted: Track | null = null;
let playing: Track | null = null;
let player: HTMLAudioElement | null = null;
let ctx: AudioContext | null = null;

function sync() {
  if (!player) return;
  const src = wanted && audio[wanted];
  if (!src || muted || document.hidden) {
    player.pause();
    return;
  }
  if (playing !== wanted) {
    player.src = src;
    playing = wanted;
  }
  player.play().catch(() => {});
}

/** ブラウザの制限で、最初のタップのあとでないと音を鳴らせない */
export function initSound() {
  muted = localStorage.getItem(KEY) === "1";
  player = new Audio();
  player.loop = true;
  player.volume = 0.45;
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

export const isMuted = () => muted;

export function setMuted(value: boolean) {
  muted = value;
  localStorage.setItem(KEY, value ? "1" : "0");
  sync();
}

export function playTrack(track: Track) {
  // result が用意されていなければ対戦曲を流し続ける
  if (track === "result" && !audio.result) return;
  wanted = track;
  sync();
}

function tone(from: number, to: number, at: number, length: number, type: OscillatorType, gain: number) {
  if (!ctx) return;
  const t = ctx.currentTime + at;
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, t);
  osc.frequency.exponentialRampToValueAtTime(to, t + length);
  amp.gain.setValueAtTime(gain, t);
  amp.gain.exponentialRampToValueAtTime(0.001, t + length);
  osc.connect(amp).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + length);
}

export function playSound(sound: Sound) {
  if (muted || ctx?.state !== "running") return;
  if (sound === "rotate") tone(520, 700, 0, 0.07, "triangle", 0.15);
  if (sound === "drop") tone(700, 220, 0, 0.22, "sine", 0.18);
  if (sound === "land") tone(150, 50, 0, 0.16, "triangle", 0.5);
  if (sound === "stamp") tone(660, 990, 0, 0.12, "sine", 0.2);
  if (sound === "gacha") [784, 988, 1319].forEach((f, i) => tone(f, f, i * 0.08, 0.25, "triangle", 0.2));
  if (sound === "win") [523, 659, 784, 1047].forEach((f, i) => tone(f, f, i * 0.12, 0.3, "triangle", 0.2));
  if (sound === "lose") [392, 330, 262].forEach((f, i) => tone(f, f * 0.94, i * 0.18, 0.35, "triangle", 0.2));
}
