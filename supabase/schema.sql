-- いとけんタワーバトル: ユーザーデータ用テーブル定義
-- Supabase ダッシュボードの SQL Editor でこのファイルの内容をそのまま実行してください。

create table if not exists public.players (
  id uuid primary key default gen_random_uuid(),
  transfer_code text not null unique,
  name text not null default '',
  coins integer not null default 100 check (coins >= 0),
  cpu_wins integer not null default 0 check (cpu_wins >= 0),
  daily_day text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 既存テーブルへの追加用（すでにテーブルがある場合も安全に実行可能）
alter table public.players
  add column if not exists cpu_wins integer not null default 0 check (cpu_wins >= 0);

create table if not exists public.player_tokens (
  token_hash text primary key,
  player_id uuid not null references public.players(id) on delete cascade,
  created_at timestamptz not null default now()
);

create index if not exists player_tokens_player_id_idx
  on public.player_tokens (player_id);

create table if not exists public.player_stamps (
  player_id uuid not null references public.players(id) on delete cascade,
  stamp_name text not null,
  count integer not null default 1 check (count > 0),
  obtained_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (player_id, stamp_name)
);

-- ブラウザからの直接読み書きを防ぎ、Next.js の API Route（service_role）経由のみ許可する
alter table public.players enable row level security;
alter table public.player_tokens enable row level security;
alter table public.player_stamps enable row level security;

grant usage on schema public to service_role;
grant all on table public.players, public.player_tokens, public.player_stamps to service_role;

-- 「1人で遊ぶ」の最高記録（ランキング用）。積めた数が多い順、同じなら高い順に並べる
alter table public.players add column if not exists best_count integer not null default 0 check (best_count >= 0);
alter table public.players add column if not exists best_height real not null default 0 check (best_height >= 0);
alter table public.players add column if not exists best_at timestamptz;

create index if not exists players_best_idx
  on public.players (best_count desc, best_height desc, best_at);

-- いとけんゲーム（スイカゲーム風）の最高スコア（ランキング用）
alter table public.players add column if not exists itoken_best_score integer not null default 0 check (itoken_best_score >= 0);
alter table public.players add column if not exists itoken_best_at timestamptz;

create index if not exists players_itoken_best_idx
  on public.players (itoken_best_score desc, itoken_best_at);

-- けしピンバトル用の解放済みステッカー（ステッカーガチャで獲得）
create table if not exists public.player_stickers (
  player_id uuid not null references public.players(id) on delete cascade,
  sticker_name text not null,
  count integer not null default 1 check (count > 0),
  obtained_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (player_id, sticker_name)
);

alter table public.player_stickers enable row level security;
grant all on table public.player_stickers to service_role;
