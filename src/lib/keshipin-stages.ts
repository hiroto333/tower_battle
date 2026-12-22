export type FloorRect = {
  x: number;
  y: number;
  hw: number;
  hh: number;
};

export type HoleRect = {
  x: number;
  y: number;
  hw: number;
  hh: number;
};

export type StageObstacle =
  | {
      kind: "block";
      x: number;
      y: number;
      hw: number;
      hh: number;
      angle: number;
      label?: "ruler" | "eraser" | "wood";
    }
  | {
      kind: "bumper";
      x: number;
      y: number;
      r: number;
    };

export type StageTheme = "oak" | "mat" | "felt" | "stone";

export type KeshiStage = {
  id: string;
  name: string;
  theme: StageTheme;
  halfW: number;
  halfH: number;
  floors: FloorRect[];
  holes?: HoleRect[];
  obstacles: StageObstacle[];
  spawns: [[number, number], [number, number]];
};

export const KESHI_STAGES: KeshiStage[] = [
  {
    id: "wide-desk",
    name: "ひろびろ教室デスク",
    theme: "oak",
    halfW: 8.4,
    halfH: 11.2,
    floors: [{ x: 0, y: 0, hw: 8.4, hh: 11.2 }],
    obstacles: [
      { kind: "block", x: -5.2, y: 0, hw: 0.45, hh: 2.3, angle: 0.18, label: "ruler" },
      { kind: "block", x: 5.2, y: 0, hw: 0.45, hh: 2.3, angle: -0.18, label: "ruler" },
      { kind: "bumper", x: -4.2, y: -5.2, r: 0.85 },
      { kind: "bumper", x: 4.2, y: 5.2, r: 0.85 },
    ],
    spawns: [
      [0, -7.2],
      [0, 7.2],
    ],
  },
  {
    id: "edge-islands",
    name: "離れ小島ブリッジ",
    theme: "mat",
    halfW: 8.4,
    halfH: 11.2,
    floors: [
      // 上の島・下の島（外周 x = ±8.2 で橋とピッタリ面一に揃える）
      { x: 0, y: -7.0, hw: 8.2, hh: 4.2 },
      { x: 0, y: 7.0, hw: 8.2, hh: 4.2 },
      // 両端をつなぐ橋（x = ±6.7, hw = 1.5 → 外端 ±8.2）
      { x: -6.7, y: 0, hw: 1.5, hh: 3.6 },
      { x: 6.7, y: 0, hw: 1.5, hh: 3.6 },
      // 中央の中州＋左右の連絡橋
      { x: 0, y: 0, hw: 2.6, hh: 2.1 },
      { x: -3.9, y: 0, hw: 1.9, hh: 0.95 },
      { x: 3.9, y: 0, hw: 1.9, hh: 0.95 },
    ],
    obstacles: [
      { kind: "bumper", x: 0, y: 0, r: 0.9 },
      { kind: "block", x: -3.2, y: -6.5, hw: 1.4, hh: 0.38, angle: 0.28, label: "eraser" },
      { kind: "block", x: 3.2, y: 6.5, hw: 1.4, hh: 0.38, angle: 0.28, label: "eraser" },
    ],
    spawns: [
      [0, -7.5],
      [0, 7.5],
    ],
  },
  {
    id: "center-pit",
    name: "ど真ん中落とし穴",
    theme: "stone",
    halfW: 8.4,
    halfH: 11.2,
    floors: [{ x: 0, y: 0, hw: 8.4, hh: 11.2 }],
    holes: [{ x: 0, y: 0, hw: 2.6, hh: 2.8 }],
    obstacles: [
      { kind: "bumper", x: -3.4, y: -3.4, r: 0.85 },
      { kind: "bumper", x: 3.4, y: -3.4, r: 0.85 },
      { kind: "bumper", x: -3.4, y: 3.4, r: 0.85 },
      { kind: "bumper", x: 3.4, y: 3.4, r: 0.85 },
    ],
    spawns: [
      [0, -7.4],
      [0, 7.4],
    ],
  },
  {
    id: "pinball-arena",
    name: "ピンボールボード",
    theme: "felt",
    halfW: 8.4,
    halfH: 11.2,
    floors: [{ x: 0, y: 0, hw: 8.4, hh: 11.2 }],
    obstacles: [
      { kind: "bumper", x: 0, y: 0, r: 1.15 },
      { kind: "bumper", x: -4.2, y: -3.2, r: 0.9 },
      { kind: "bumper", x: 4.2, y: -3.2, r: 0.9 },
      { kind: "bumper", x: -4.2, y: 3.2, r: 0.9 },
      { kind: "bumper", x: 4.2, y: 3.2, r: 0.9 },
      { kind: "block", x: -6.2, y: -8.0, hw: 1.6, hh: 0.35, angle: 0.65, label: "wood" },
      { kind: "block", x: 6.2, y: -8.0, hw: 1.6, hh: 0.35, angle: -0.65, label: "wood" },
      { kind: "block", x: -6.2, y: 8.0, hw: 1.6, hh: 0.35, angle: -0.65, label: "wood" },
      { kind: "block", x: 6.2, y: 8.0, hw: 1.6, hh: 0.35, angle: 0.65, label: "wood" },
    ],
    spawns: [
      [0, -7.6],
      [0, 7.6],
    ],
  },
  {
    id: "twin-atoll",
    name: "外周リング島",
    theme: "oak",
    halfW: 8.8,
    halfH: 11.2,
    floors: [
      { x: 0, y: 0, hw: 4.4, hh: 10.6 },
      { x: -7.1, y: 0, hw: 1.7, hh: 6.85 },
      { x: 7.1, y: 0, hw: 1.7, hh: 6.85 },
      { x: -5.4, y: -5.6, hw: 2.0, hh: 1.25 },
      { x: 5.4, y: -5.6, hw: 2.0, hh: 1.25 },
      { x: -5.4, y: 5.6, hw: 2.0, hh: 1.25 },
      { x: 5.4, y: 5.6, hw: 2.0, hh: 1.25 },
    ],
    obstacles: [
      { kind: "block", x: 0, y: 0, hw: 1.7, hh: 0.4, angle: 0, label: "ruler" },
      { kind: "bumper", x: -7.1, y: 0, r: 0.8 },
      { kind: "bumper", x: 7.1, y: 0, r: 0.8 },
    ],
    spawns: [
      [0, -7.4],
      [0, 7.4],
    ],
  },
  {
    id: "zigzag-straits",
    name: "ジグザグ海峡",
    theme: "mat",
    halfW: 8.6,
    halfH: 11.4,
    floors: [
      { x: -1.4, y: -7.4, hw: 6.8, hh: 3.8 },
      { x: 1.6, y: 0, hw: 6.6, hh: 3.2 },
      { x: -1.4, y: 7.4, hw: 6.8, hh: 3.8 },
      { x: 4.1, y: -3.8, hw: 1.8, hh: 1.6 },
      { x: 4.1, y: 3.8, hw: 1.8, hh: 1.6 },
      { x: -6.4, y: 0, hw: 1.8, hh: 4.8 },
    ],
    obstacles: [
      { kind: "bumper", x: 1.8, y: 0, r: 0.95 },
      { kind: "block", x: -2.4, y: -4.6, hw: 1.5, hh: 0.36, angle: -0.25, label: "wood" },
      { kind: "block", x: -2.4, y: 4.6, hw: 1.5, hh: 0.36, angle: 0.25, label: "wood" },
    ],
    spawns: [
      [-1.4, -7.8],
      [-1.4, 7.8],
    ],
  },
];

export function stageByIndex(index: number): KeshiStage {
  const safe = ((index % KESHI_STAGES.length) + KESHI_STAGES.length) % KESHI_STAGES.length;
  return KESHI_STAGES[safe];
}

/** 座標 (x, y) がステージ上の床から落ちているかどうか */
export function isOffStage(stage: KeshiStage, x: number, y: number): boolean {
  if (stage.holes) {
    for (const h of stage.holes) {
      if (Math.abs(x - h.x) <= h.hw && Math.abs(y - h.y) <= h.hh) {
        return true;
      }
    }
  }
  for (const f of stage.floors) {
    if (Math.abs(x - f.x) <= f.hw && Math.abs(y - f.y) <= f.hh) {
      return false;
    }
  }
  return true;
}

const SAFETY_DIRS: [number, number][] = Array.from({ length: 12 }, (_, i) => {
  const a = (Math.PI * 2 * i) / 12;
  return [Math.cos(a), Math.sin(a)];
});
const SAFETY_RADII = [0.25, 0.5, 0.8, 1.15, 1.55, 2.0, 2.5];

/**
 * 座標 (x, y) から最も近い崖（床の外側または落とし穴）までの安全距離（0〜2.5m）。
 * 複数の床パーツが重なる橋や離れ小島でも正確に「落ちにくさ」を測れる。
 */
export function floorSafetyMargin(stage: KeshiStage, x: number, y: number): number {
  if (isOffStage(stage, x, y)) return 0;
  for (let ri = 0; ri < SAFETY_RADII.length; ri++) {
    const r = SAFETY_RADII[ri];
    for (let di = 0; di < SAFETY_DIRS.length; di++) {
      const [dx, dy] = SAFETY_DIRS[di];
      if (isOffStage(stage, x + dx * r, y + dy * r)) {
        return ri === 0 ? 0.1 : SAFETY_RADII[ri - 1];
      }
    }
  }
  return SAFETY_RADII[SAFETY_RADII.length - 1];
}

