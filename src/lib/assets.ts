import data from "@/generated/assets.json";

export type Sticker = {
  name: string;
  src: string;
  /** 物理世界での画像の大きさと、画像左上から見た重心の位置 */
  w: number;
  h: number;
  cx: number;
  cy: number;
  polys: number[][][];
};

export type Track = "title" | "battle" | "result";

export const stickers = data.stickers as Sticker[];
export const audio = data.audio as Partial<Record<Track | "bgm", string>>;
