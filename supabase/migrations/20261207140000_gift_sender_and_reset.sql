-- Подарки без отправителя-аккаунта (подарок создаёт администратор) и
-- защита от повторного принятия одного и того же подарка.
alter table public.gifts alter column sender_id drop not null;
alter table public.gifts add column if not exists sender_name text not null default '';

grant select, insert, update, delete on public.gifts to service_role;
