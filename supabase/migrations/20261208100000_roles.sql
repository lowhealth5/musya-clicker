-- Роли пользователей: player / moderator / admin.
alter table public.accounts add column if not exists role text not null default 'player';
do $$ begin
  alter table public.accounts add constraint accounts_role_check check (role in ('player','moderator','admin'));
exception when duplicate_object then null;
end $$;
update public.accounts set role = 'admin' where lower(login) in ('lowhealth5','admin');
