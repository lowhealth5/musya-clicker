-- Аккаунты, прогресс, уведомления, подарки, промокоды и объявления.
-- Всё доступно только через Edge Functions с ключом service_role.

create table if not exists public.accounts (
  id uuid primary key default gen_random_uuid(),
  login text not null unique,
  nick text not null default 'Гость',
  pass_hash text not null,
  salt text not null,
  player_id text unique,
  banned boolean not null default false,
  created_at timestamptz not null default now(),
  last_login timestamptz not null default now()
);

create table if not exists public.account_state (
  account_id uuid primary key references public.accounts(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  type text not null default 'system',
  title text not null,
  body text not null default '',
  data jsonb not null default '{}'::jsonb,
  image text,
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists notifications_account_idx on public.notifications (account_id, created_at desc);

create table if not exists public.gifts (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references public.accounts(id) on delete cascade,
  receiver_id uuid not null references public.accounts(id) on delete cascade,
  reward jsonb not null,
  message text not null default '',
  status text not null default 'pending',
  created_at timestamptz not null default now(),
  accepted_at timestamptz
);
create index if not exists gifts_receiver_idx on public.gifts (receiver_id, status, created_at desc);

create table if not exists public.promo_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  reward jsonb not null,
  max_uses integer not null default 1,
  uses integer not null default 0,
  expires_at timestamptz,
  target_account uuid references public.accounts(id) on delete set null,
  enabled boolean not null default true,
  created_by text not null default 'admin',
  created_at timestamptz not null default now()
);

create table if not exists public.promo_uses (
  code_id uuid not null references public.promo_codes(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  used_at timestamptz not null default now(),
  primary key (code_id, account_id)
);

create table if not exists public.announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text not null default '',
  image text,
  created_by text not null default 'admin',
  created_at timestamptz not null default now()
);

create table if not exists public.admin_logs (
  id uuid primary key default gen_random_uuid(),
  admin text not null default 'admin',
  action text not null,
  target text not null default '',
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists admin_logs_created_idx on public.admin_logs (created_at desc);

alter table public.players add column if not exists account_id uuid;
create index if not exists players_account_idx on public.players (account_id);

grant select, insert, update, delete on public.accounts, public.account_state,
  public.notifications, public.gifts, public.promo_codes, public.promo_uses,
  public.announcements, public.admin_logs to service_role;
