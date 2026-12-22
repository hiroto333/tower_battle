export type ChaosRuleId =
  | "heavyGravity"
  | "lowGravity"
  | "slippery"
  | "bouncy"
  | "quake"
  | "chaosSize"
  | "speedTurn";

export type ChaosRules = Record<ChaosRuleId, boolean>;

export type ChaosRuleMeta = {
  id: ChaosRuleId;
  label: string;
  desc: string;
};

export const CHAOS_RULES: ChaosRuleMeta[] = [
  { id: "heavyGravity", label: "超ハイパー重力", desc: "重力が 2 倍！ドスンと重く衝撃もデカい" },
  { id: "lowGravity", label: "月面低重力", desc: "重力が約 1/3！フワフワ浮いてなかなか止まらない" },
  { id: "slippery", label: "ツルツル氷の床", desc: "摩擦がほぼゼロ！乗せてもツルッと滑る" },
  { id: "bouncy", label: "スーパーボール", desc: "反発力アップ！ビヨンビヨン跳ねまくる" },
  { id: "quake", label: "ランダム地震", desc: "落下中にときどき横揺れが発生してタワーが揺れる" },
  { id: "chaosSize", label: "巨大化・ミニ化", desc: "ステッカーが毎回 0.65〜1.55 倍でランダム出現" },
  { id: "speedTurn", label: "早押し 10 秒", desc: "1 ターンの制限時間が 30 秒 → 10 秒に短縮" },
];

export function defaultChaosRules(): ChaosRules {
  return {
    heavyGravity: false,
    lowGravity: false,
    slippery: false,
    bouncy: false,
    quake: false,
    chaosSize: true,
    speedTurn: false,
  };
}

export function sanitizeChaosRules(v: unknown): ChaosRules {
  const base = defaultChaosRules();
  if (!v || typeof v !== "object") return base;
  const obj = v as Record<string, unknown>;
  for (const r of CHAOS_RULES) {
    base[r.id] = Boolean(obj[r.id]);
  }
  return base;
}

export function activeChaosLabels(rules?: ChaosRules | null): string[] {
  if (!rules) return [];
  return CHAOS_RULES.filter((r) => rules[r.id]).map((r) => r.label);
}
