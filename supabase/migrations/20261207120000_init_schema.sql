create table if not exists public.players (
  id text primary key,
  nick text default 'Гость',
  fish numeric default 0,
  mycr numeric default 0,
  level integer default 1,
  achievements jsonb default '[]'::jsonb,
  last_visit timestamptz default now(),
  banned boolean default false,
  created_at timestamptz default now()
);

create index if not exists players_last_visit_idx on public.players (last_visit desc);
