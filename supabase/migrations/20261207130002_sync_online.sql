-- Полный гостевой снимок: прогресс с телефона переносится при входе в аккаунт.
create table if not exists public.guest_state (
  player_id text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
grant select, insert, update, delete on public.guest_state to service_role;

-- Время последнего запроса аккаунта — для точки «онлайн» в админке.
alter table public.accounts add column if not exists last_seen timestamptz not null default now();
