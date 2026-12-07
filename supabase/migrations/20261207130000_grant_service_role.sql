-- Админка и Edge Functions читают/пишут таблицу игроков от имени service_role.
-- Без этих прав запрос падает с ошибкой 42501: permission denied for table players.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.players TO service_role;
