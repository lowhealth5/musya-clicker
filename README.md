# Муся-кликер на GitHub Pages + Supabase

GitHub Pages отдаёт только статику, поэтому база и серверная авторизация вынесены в **Supabase Edge Functions** (Deno). localStorage остаётся локальным кэшем, игра без API работает как раньше.

## Структура
```
index.html              игра (корень GitHub Pages)
musya-clicker.html      исходник игры
config.js               window.MUSYA_API (пусто = локальный режим)
admin/index.html        админка /admin/
supabase/functions/     player, save, admin + _shared.ts
supabase/schema.sql     SQL для базы
.gitignore              исключает .env
```

## 1. Supabase — база
1. Создай проект на https://supabase.com.
2. В **SQL Editor** выполни `supabase/schema.sql` (создаёт таблицу `players`).
3. В **Project Settings → API** скопируй `Project URL` и `service_role key`.

## 2. Supabase — секреты
В терминале (нужен Supabase CLI):

```bash
supabase login
supabase link --project-ref <твой-project-ref>
supabase secrets set SESSION_SECRET="long-random-string"
supabase secrets set ADMIN_PASSWORD_HASH="f41e55158661632b52fd8dd48a667e77b8bf43add520b1bee5b7dc5ded1782f1"
```

`SUPABASE_URL` и `SUPABASE_SERVICE_ROLE_KEY` Edge Functions получают автоматически. Пароль `ZQbobrik12` в открытом виде нигде в коде не лежит — хранится только хэш.

Если нужно сменить пароль:

```bash
node -e "const c=require('crypto');console.log(c.createHash('sha256').update('musya-admin-salt:'+process.argv[1]).digest('hex'))" 'НОВЫЙ_ПАРОЛЬ'
```

## 3. Supabase — деплой функций

```bash
supabase functions deploy player
supabase functions deploy save
supabase functions deploy admin
```

Адрес API будет таким:

```
https://<project-ref>.supabase.co/functions/v1
```

## 4. config.js

```js
window.MUSYA_API = 'https://<project-ref>.supabase.co/functions/v1';
```

Закоммить и запушить.

## 5. GitHub Pages
1. Залей папку проекта в GitHub.
2. **Settings → Pages → Source**: `main` + `/ (root)` → Save.
3. Сайт: `https://<логин>.github.io/<репозиторий>/`
4. Админка: `https://<логин>.github.io/<репозиторий>/admin/`
5. Админ: логин `admin`, пароль `ZQbobrik12`.

## 6. Проверка
- В «Профиле» игры появился ID вместо «локальный режим».
- Через 30 секунд или после сделки в Supabase → Table Editor → `players` появляется строка.
- `/admin/` показывает таблицу, поиск, сортировку и сводку.

## 7. Обновления
- Игра/админка → обычный `git push` → GitHub Pages обновляется сам.
- Функции → `supabase functions deploy ...`.
- Адрес API меняется только в `config.js`.
- Секреты — только через `supabase secrets set`, не в репозитории.

## Важно про cookie
Игра на `github.io`, API на `supabase.co` — разные сайты, поэтому функции ставят `SameSite=None; Secure` и отвечают с CORS + `Access-Control-Allow-Credentials: true`. Если браузер блокирует сторонние cookie, use custom domain одного уровня для игры и API.
