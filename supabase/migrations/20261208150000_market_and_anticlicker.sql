-- Общий рынок $MYCR: цена, объёмы торгов и история, одинаковые для всех игроков.
create table if not exists public.market_state (
  id integer primary key default 1 check (id = 1),
  price double precision not null default 1,
  buy_volume double precision not null default 0,
  sell_volume double precision not null default 0,
  history jsonb not null default '[]'::jsonb,
  last_drift_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
insert into public.market_state (id) values (1) on conflict (id) do nothing;

create table if not exists public.market_trades (
  id text primary key,
  side text not null check (side in ('buy','sell')),
  amount double precision not null,
  price double precision not null,
  player_id text,
  account_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists market_trades_created_idx on public.market_trades (created_at desc);

-- Антикликер: блокировки и лог срабатываний.
alter table public.accounts add column if not exists anticlick_banned_until timestamptz;
alter table public.players add column if not exists anticlick_banned_until timestamptz;
create table if not exists public.anticlick_logs (
  id uuid primary key default gen_random_uuid(),
  account_id uuid,
  player_id text,
  login text not null default '',
  cps double precision not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists anticlick_logs_created_idx on public.anticlick_logs (created_at desc);

grant select, insert, update, delete on public.market_state, public.market_trades,
  public.anticlick_logs to service_role;
