-- Версия пароля: смена пароля админом делает все старые сессии недействительными.
alter table public.accounts add column if not exists pw_ver integer not null default 0;
alter table public.accounts add column if not exists password_changed_at timestamptz;
