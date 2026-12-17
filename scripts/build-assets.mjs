// assets/ に置かれた写真と音を、ゲームで使える形に変換する。
// npm run dev / npm run build の前に自動で実行される。
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import earcut from "earcut";
import sharp from "sharp";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SIZE = 440; // 長辺のピクセル数
const BORDER = 6; // ステッカーの白フチ
const MAX_POINTS = 34; // 当たり判定の輪郭の頂点数
const IMAGE = /\.(png|jpe?g|webp|avif|svg)$/i;
const STAMP = /\.(png|jpe?g|webp|avif|svg|gif)$/i;
const STAMP_SIZE = 320;
const RARITIES = ["N", "R", "SR"];
const AUDIO = /\.(mp3|m4a|ogg|wav)$/i;
const TRACKS = ["title", "battle", "result", "bgm"];

async function list(dir) {
  const names = await readdir(path.join(ROOT, dir)).catch(() => []);
  return names.filter((n) => !n.startsWith(".")).sort();
}

const hash = (buf) => createHash("sha1").update(buf).digest("hex").slice(0, 12);

/** 写真に透明部分がなければ角丸の四角に切り抜く */
async function loadPixels(file) {
  const base = sharp(file, { density: 200 })
    .rotate()
    .resize(SIZE, SIZE, { fit: "inside" })
    .ensureAlpha();
  const { data, info } = await base.raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  let clear = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 128) clear++;
  const opaque = clear < w * h * 0.01;
  if (opaque) {
    const r = Math.min(w, h) * 0.12;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const dx = Math.max(r - x - 0.5, x + 0.5 - (w - r), 0);
        const dy = Math.max(r - y - 0.5, y + 0.5 - (h - r), 0);
        if (Math.hypot(dx, dy) > r) data[(y * w + x) * 4 + 3] = 0;
      }
  }
  return { data, w, h, opaque };
}

/** 周囲に白フチを付け、本体とつながっていないゴミを消す */
function addBorder({ data, w, h }) {
  const pad = BORDER + 3;
  const W = w + pad * 2;
  const H = h + pad * 2;
  const solid = (x, y) => x >= 0 && y >= 0 && x < w && y < h && data[(y * w + x) * 4 + 3] >= 128;
  const border = new Float32Array(W * H);
  const reach = BORDER + 1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!solid(x, y)) continue;
      const inner = solid(x - 1, y) && solid(x + 1, y) && solid(x, y - 1) && solid(x, y + 1);
      if (inner) {
        border[(y + pad) * W + x + pad] = 1;
        continue;
      }
      for (let dy = -reach; dy <= reach; dy++)
        for (let dx = -reach; dx <= reach; dx++) {
          const a = Math.min(1, BORDER + 0.5 - Math.hypot(dx, dy));
          const i = (y + pad + dy) * W + x + pad + dx;
          if (a > border[i]) border[i] = a;
        }
    }

  const label = new Int32Array(W * H);
  let best = 0;
  let bestSize = 0;
  let next = 0;
  for (let s = 0; s < W * H; s++) {
    if (border[s] < 0.5 || label[s]) continue;
    label[s] = ++next;
    const stack = [s];
    let size = 0;
    while (stack.length) {
      const i = stack.pop();
      size++;
      for (const j of [i - 1, i + 1, i - W, i + W])
        if (border[j] >= 0.5 && !label[j]) {
          label[j] = next;
          stack.push(j);
        }
    }
    if (size > bestSize) [best, bestSize] = [next, size];
  }

  const out = Buffer.alloc(W * H * 4);
  const mask = new Uint8Array(W * H);
  for (let y = 1; y < H - 1; y++)
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const near = [i, i - 1, i + 1, i - W, i + W].some((j) => label[j] === best);
      if (!near) continue;
      if (label[i] === best) mask[i] = 1;
      const sx = x - pad;
      const sy = y - pad;
      const inside = sx >= 0 && sy >= 0 && sx < w && sy < h;
      const s = (sy * w + sx) * 4;
      const a = inside ? data[s + 3] / 255 : 0;
      for (let c = 0; c < 3; c++)
        out[i * 4 + c] = Math.round((inside ? data[s + c] * a : 0) + 255 * (1 - a));
      out[i * 4 + 3] = Math.round(255 * Math.max(a, border[i]));
    }
  return { pixels: out, mask, W, H };
}

/** マスクの外周をピクセルの縁に沿ってたどる（時計回り） */
function trace(mask, W, H) {
  const on = (x, y) => x >= 0 && y >= 0 && x < W && y < H && mask[y * W + x] === 1;
  const start = mask.indexOf(1);
  const sx = start % W;
  const sy = Math.floor(start / W);
  const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  // 進行方向の右手側が塗り、左手側が空になるように進む
  const right = [[0, 0], [-1, 0], [-1, -1], [0, -1]];
  const left = [[0, -1], [0, 0], [-1, 0], [-1, -1]];
  let [x, y, d] = [sx, sy, 0];
  const points = [];
  do {
    points.push([x, y]);
    x += dirs[d][0];
    y += dirs[d][1];
    if (on(x + left[d][0], y + left[d][1])) d = (d + 3) % 4;
    else if (!on(x + right[d][0], y + right[d][1])) d = (d + 1) % 4;
  } while (x !== sx || y !== sy || d !== 0);
  return points;
}

function rdp(points, eps) {
  if (points.length < 3) return points;
  const [a, b] = [points[0], points[points.length - 1]];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  let far = 0;
  let dist = -1;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const d = len
      ? Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / len
      : Math.hypot(p[0] - a[0], p[1] - a[1]);
    if (d > dist) [far, dist] = [i, d];
  }
  if (dist <= eps) return [a, b];
  return [...rdp(points.slice(0, far + 1), eps).slice(0, -1), ...rdp(points.slice(far), eps)];
}

function simplify(points) {
  // 始点から一番遠い点で二つに割ってから簡略化する
  let far = 0;
  let dist = 0;
  points.forEach((p, i) => {
    const d = Math.hypot(p[0] - points[0][0], p[1] - points[0][1]);
    if (d > dist) [far, dist] = [i, d];
  });
  for (let eps = 2; ; eps *= 1.25) {
    const out = [
      ...rdp(points.slice(0, far + 1), eps).slice(0, -1),
      ...rdp([...points.slice(far), points[0]], eps).slice(0, -1),
    ];
    if (out.length <= MAX_POINTS) return out;
  }
}

const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const areaOf = (poly) =>
  poly.reduce((s, p, i) => {
    const q = poly[(i + 1) % poly.length];
    return s + (p[0] * q[1] - q[0] * p[1]) / 2;
  }, 0);

/** 三角形に分割し、凸のまま合体できるものをまとめる（Box2D は 8 頂点まで） */
function decompose(outline) {
  const index = earcut(outline.flat());
  const polys = [];
  for (let i = 0; i < index.length; i += 3) {
    const t = [index[i], index[i + 1], index[i + 2]];
    polys.push(areaOf(t.map((k) => outline[k])) < 0 ? t.reverse() : t);
  }
  const convex = (p) =>
    p.every((_, i) => cross(outline[p[i]], outline[p[(i + 1) % p.length]], outline[p[(i + 2) % p.length]]) > 1);
  const merge = (a, b) => {
    for (let i = 0; i < a.length; i++)
      for (let j = 0; j < b.length; j++) {
        if (a[i] !== b[(j + 1) % b.length] || a[(i + 1) % a.length] !== b[j]) continue;
        const m = [];
        for (let k = 0; k < a.length; k++) m.push(a[(i + 1 + k) % a.length]);
        for (let k = 2; k < b.length; k++) m.push(b[(j + k) % b.length]);
        return m.length <= 8 && new Set(m).size === m.length && convex(m) ? m : null;
      }
    return null;
  };
  for (let again = true; again; ) {
    again = false;
    search: for (let i = 0; i < polys.length; i++)
      for (let j = i + 1; j < polys.length; j++) {
        const m = merge(polys[i], polys[j]);
        if (!m) continue;
        polys[i] = m;
        polys.splice(j, 1);
        again = true;
        break search;
      }
  }
  return polys.map((p) => p.map((k) => outline[k])).filter((p) => areaOf(p) > 12);
}

async function buildSticker(file) {
  const photo = await loadPixels(file);
  const { pixels, mask, W, H } = addBorder(photo);
  if (!mask.includes(1)) throw new Error("画像がすべて透明です");
  const polys = decompose(simplify(trace(mask, W, H)));
  if (!polys.length) throw new Error("輪郭を作れませんでした");

  // 重心を原点にする
  let [area, cx, cy] = [0, 0, 0];
  for (const p of polys)
    for (let i = 1; i < p.length - 1; i++) {
      const a = cross(p[0], p[i], p[i + 1]) / 2;
      area += a;
      cx += (a * (p[0][0] + p[i][0] + p[i + 1][0])) / 3;
      cy += (a * (p[0][1] + p[i][1] + p[i + 1][1])) / 3;
    }
  cx /= area;
  cy /= area;

  const webp = await sharp(pixels, { raw: { width: W, height: H, channels: 4 } })
    .webp({ quality: 88 })
    .toBuffer();
  const stem = path.parse(file).name.normalize("NFC");
  const [, name, scale] = stem.match(/^(.*?)(?:@(\d+(?:\.\d+)?))?$/);
  const size = Math.min(1.8, Math.max(0.5, Number(scale ?? 1) || 1));

  // 面積がそろうように縮尺を決める。細長い写真は長さで頭打ちにする
  const unit = Math.min(1.4 / Math.sqrt(area), 2.6 / Math.max(W, H)) * size;
  const r = (n) => Math.round(n * 1e4) / 1e4;
  const src = `/stickers/${hash(webp)}.webp`;
  await writeFile(path.join(ROOT, "public", src), webp);
  return {
    opaque: photo.opaque,
    sticker: {
      name,
      src,
      w: r(W * unit),
      h: r(H * unit),
      cx: r(cx * unit),
      cy: r(cy * unit),
      // 画像は下向き、物理世界は上向きが正なので反転し、反時計回りに並べ直す
      polys: polys.map((p) => p.map(([x, y]) => [r((x - cx) * unit), r((cy - y) * unit)]).reverse()),
    },
  };
}

/**
 * スタンプを同じ大きさの正方形にそろえる。端の文字などが切れないよう、切り抜かずに全体を収める。
 * 背景つきの写真は、余白をその写真のぼかしで埋めて角を丸める。
 */
async function buildStamp(file) {
  const size = { width: STAMP_SIZE, height: STAMP_SIZE };
  const clear = { r: 0, g: 0, b: 0, alpha: 0 };
  const webp = { quality: 85 };
  if (/\.gif$/i.test(file))
    return sharp(file, { animated: true })
      .resize({ ...size, fit: "contain", background: clear })
      .webp(webp)
      .toBuffer();

  const photo = await sharp(file, { density: 200 }).rotate().png().toBuffer();
  if (!(await sharp(photo).stats()).isOpaque)
    return sharp(await sharp(photo).trim({ background: clear, threshold: 10 }).toBuffer())
      .resize({ ...size, fit: "contain", background: clear })
      .webp(webp)
      .toBuffer();

  const r = STAMP_SIZE * 0.1;
  const corner = `<svg width="${STAMP_SIZE}" height="${STAMP_SIZE}"><rect width="100%" height="100%" rx="${r}"/></svg>`;
  const whole = await sharp(photo).resize({ ...size, fit: "inside" }).toBuffer();
  const filled = await sharp(photo)
    .resize({ ...size, fit: "cover" })
    .blur(14)
    .composite([{ input: whole }])
    .png()
    .toBuffer();
  return sharp(filled)
    .ensureAlpha()
    .composite([{ input: Buffer.from(corner), blend: "dest-in" }])
    .webp(webp)
    .toBuffer();
}

await rm(path.join(ROOT, "public/stickers"), { recursive: true, force: true });
await rm(path.join(ROOT, "public/audio"), { recursive: true, force: true });
await rm(path.join(ROOT, "public/stamps"), { recursive: true, force: true });
for (const d of ["public/stickers", "public/audio", "public/stamps", "src/generated"])
  await mkdir(path.join(ROOT, d), { recursive: true });

const dir = "assets/stickers";
const placed = await list(dir);
for (const n of placed.filter((n) => !IMAGE.test(n)))
  console.warn(`⚠ ${n}: 対応していない形式です（PNG / JPG / WebP にしてください）`);
const files = placed.filter((n) => IMAGE.test(n));

const stickers = [];
for (const n of files) {
  try {
    const { sticker, opaque } = await buildSticker(path.join(ROOT, dir, n));
    stickers.push(sticker);
    if (opaque) console.warn(`⚠ ${n}: 背景が透明ではないので、四角いステッカーになります`);
  } catch (e) {
    console.warn(`⚠ ${n}: 読み込めませんでした（${e.message}）`);
  }
}
if (!stickers.length) throw new Error("assets/stickers に使える画像が 1 枚もありません");

// スタンプは名前を ID として使う（画像を差し替えても、持っている人の分は残る）
const stamps = [];
for (const n of await list("assets/stamps")) {
  const [, name, mark] = path.parse(n).name.normalize("NFC").match(/^(.*?)(?:@([A-Za-z]+))?$/);
  const rarity = (mark ?? "N").toUpperCase();
  if (!STAMP.test(n)) {
    console.warn(`⚠ ${n}: 対応していない形式です（PNG / JPG / WebP / GIF にしてください）`);
    continue;
  }
  if (!name || !RARITIES.includes(rarity)) {
    console.warn(`⚠ ${n}: 使いません（「名前@R.png」のように、@ の後ろは ${RARITIES.join(" / ")} にしてください）`);
    continue;
  }
  if (stamps.some((s) => s.name === name)) {
    console.warn(`⚠ ${n}: 同じ名前のスタンプがあるので使いません`);
    continue;
  }
  try {
    const webp = await buildStamp(path.join(ROOT, "assets/stamps", n));
    const src = `/stamps/${hash(webp)}.webp`;
    await writeFile(path.join(ROOT, "public", src), webp);
    stamps.push({ name, src, rarity });
  } catch (e) {
    console.warn(`⚠ ${n}: 読み込めませんでした（${e.message}）`);
  }
}

const audio = {};
for (const n of await list("assets/audio")) {
  const { name, ext } = path.parse(n);
  if (!AUDIO.test(n) || !TRACKS.includes(name)) {
    console.warn(`⚠ ${n}: 使いません（ファイル名は ${TRACKS.join(" / ")}、形式は mp3 / m4a / ogg / wav）`);
    continue;
  }
  const from = path.join(ROOT, "assets/audio", n);
  const to = `/audio/${name}-${hash(await readFile(from))}${ext.toLowerCase()}`;
  await copyFile(from, path.join(ROOT, "public", to));
  audio[name] = to;
}

await writeFile(path.join(ROOT, "src/generated/assets.json"), JSON.stringify({ stickers, stamps, audio }));
console.log(`ステッカー ${stickers.length} 枚、スタンプ ${stamps.length} 個、BGM ${Object.keys(audio).length} 曲を取り込みました`);
