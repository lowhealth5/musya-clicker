-- Реферальная программа: одна активная связь на приглашённого и история отвязок.
create table if not exists public.referrals (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  inviter_id uuid not null references public.accounts(id) on delete cascade,
  invitee_account_id uuid references public.accounts(id) on delete set null,
  invitee_pid text,
  active boolean not null default true,
  activated boolean not null default false,
  bonus_paid boolean not null default false,
  bonus_total numeric not null default 0,
  created_at timestamptz not null default now(),
  activated_at timestamptz,
  closed_at timestamptz
);
create unique index if not exists referrals_active_account on public.referrals(invitee_account_id) where active and invitee_account_id is not null;
create unique index if not exists referrals_active_pid on public.referrals(invitee_pid) where active and invitee_pid is not null;
create index if not exists referrals_inviter_idx on public.referrals(inviter_id);
create index if not exists referrals_invitee_idx on public.referrals(invitee_account_id);
grant select, insert, update, delete on public.referrals to service_role;
