import { accountCookie, applyGameReward, cors, cookie, dbFetch, dbJson, dbOne, encVal, json, logAdmin, sameSite, secureCookie, sha256, sign, verify } from '../_shared.ts';

const NAME = 'musya_admin';
const SALT = 'musya-admin-salt';
const AGE = 60 * 60 * 12;
const LV = [0, 50, 200, 800, 3e3, 1e4, 4e4, 1.5e5, 6e5, 2.5e6, 1e7, 4e7, 1.5e8, 6e8, 2.5e9, 1e10, 4e10, 1.5e11, 6e11, 2.5e12, 1e13, 4e13, 1.5e14, 6e14, 2.5e15, 1e16];

function sessionCookie(req: Request, value: string): string {
  return `${NAME}=${value}; HttpOnly; SameSite=${sameSite(req)}; Path=/; Max-Age=${value ? AGE : 0};${secureCookie(req)}`;
}
const n = (v: any): number => { const x = Number(v); return isFinite(x) ? x : 0; };
const patch = (path: string, body: any) => dbFetch(path, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }, body: JSON.stringify(body) });
const post = (path: string, body: any, prefer = 'return=minimal') => dbFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Prefer': prefer }, body: JSON.stringify(body) });
const del = (path: string) => dbFetch(path, { method: 'DELETE', headers: { 'Prefer': 'return=minimal' } });

async function notify(accountId: string, type: string, title: string, body: string, data: any = {}) {
  await post('/rest/v1/notifications', { account_id: accountId, type, title, body, data });
}
async function accountById(id: string) {
  return dbOne(`/rest/v1/accounts?id=eq.${encVal(id)}&select=*`);
}
async function stateOf(id: string) {
  const r = await dbOne(`/rest/v1/account_state?account_id=eq.${encVal(id)}&select=data`);
  return r?.data || {};
}
async function syncPlayer(a: any, st: any) {
  if (!a.player_id) return;
  const main = st?.['musya-clicker'] || {};
  let level = 1;
  for (let i = 1; i < LV.length; i++) { if (n(main.t) >= LV[i]) level = i + 1; else break }
  await patch(`/rest/v1/players?id=eq.${encVal(a.player_id)}`, {
    nick: a.nick || 'Гость', fish: Math.floor(n(main.c)), mycr: Math.round(n(main.mysr) * 100) / 100,
    level, achievements: Object.keys((st?.['musya-ach-v1'] || {}).got || {}), last_visit: new Date().toISOString()
  });
}
function setLevel(st: any, level: number) {
  st['musya-clicker'] = st['musya-clicker'] || {};
  const lv = Math.max(1, Math.min(LV.length, Math.floor(level)));
  st['musya-clicker'].t = LV[lv - 1];
  return st;
}
async function saveState(id: string, st: any) {
  await post('/rest/v1/account_state', { account_id: id, data: st, updated_at: new Date().toISOString() }, 'resolution=merge-duplicates,return=minimal');
}
async function sendToAll(title: string, body: string, image: string | null, data: any = {}) {
  const accs = await dbJson('/rest/v1/accounts?select=id&banned=eq.false&limit=2000');
  for (const a of accs) {
    await post('/rest/v1/notifications', { account_id: a.id, type: data.type || 'announce', title, body, image, data });
  }
  return accs.length;
}

Deno.serve(async (req: Request) => {
  const h = cors(req);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
  const action = new URL(req.url).searchParams.get('action') || 'me';
  const admin = await verify(await cookie(req, NAME));

  if (action === 'me') return json({ ok: !!admin, login: admin ? 'admin' : null }, 200, h);

  if (action === 'login') {
    if (req.method !== 'POST') return json({ error: 'method' }, 405, h);
    let body: any = {}; try { body = await req.json(); } catch (_) {}
    const expected = Deno.env.get('ADMIN_PASSWORD_HASH') || '';
    const got = await sha256(SALT + ':' + String(body.password || ''));
    if (body.login !== 'admin' || !expected || got !== expected) return json({ error: 'bad credentials' }, 401, h);
    const token = await sign({ sub: 'admin', exp: Date.now() + AGE * 1000 });
    return json({ ok: true }, 200, { ...h, 'Set-Cookie': sessionCookie(req, token) });
  }
  if (action === 'logout') return json({ ok: true }, 200, { ...h, 'Set-Cookie': sessionCookie(req, '') });
  if (!admin || admin.sub !== 'admin') return json({ error: 'unauthorized' }, 401, h);

  let b: any = {};
  if (req.method === 'POST') { try { b = await req.json(); } catch (_) {} }
  const url = Deno.env.get('SUPABASE_URL');
  if (!url) return json({ error: 'db not configured' }, 503, h);

  try {
    /* ===== Таблица игроков (гости + аккаунты) ===== */
    if (action === 'list') {
      const r = await fetch(url + '/rest/v1/players?select=*&order=last_visit.desc&limit=500', { headers: { ...({ 'Content-Type': 'application/json', 'apikey': Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '', 'Authorization': `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''}` }) } });
      if (!r.ok) return json({ error: await r.text() }, 502, h);
      return new Response(await r.text(), { status: 200, headers: h });
    }

    if (action === 'users') {
      const acc = await dbJson('/rest/v1/accounts?select=id,login,nick,banned,player_id,created_at,last_login,last_seen&order=last_seen.desc&limit=1000');
      const pl = await dbJson('/rest/v1/players?select=id,account_id,nick,fish,mycr,level,achievements,last_visit,banned&order=last_visit.desc&limit=1000');
      /* Полный снимок прогресса — админка видит те же системы, что и игрок */
      const states = await dbJson('/rest/v1/account_state?select=account_id,data&limit=1000');
      const byId = new Map((states || []).map((s: any) => [s.account_id, s.data || {}]));
      return json({ ok: true, accounts: (acc || []).map((a: any) => ({ ...a, state: byId.get(a.id) || {} })), players: pl }, 200, h);
    }

    /* ===== Начисления и балансы ===== */
    if (action === 'grant') {
      const a = await accountById(String(b.id || ''));
      if (!a) return json({ error: 'Аккаунт не найден' }, 404, h);
      const reward = b.reward;
      if (!reward || !['fish', 'mycr', 'shard', 'soul', 'item', 'case'].includes(reward.kind)) return json({ error: 'Неизвестная награда' }, 400, h);
      const st = await stateOf(a.id);
      applyGameReward(st, reward);
      await saveState(a.id, st);
      await syncPlayer(a, st);
      await notify(a.id, 'admin', 'Награда от администратора', String(b.message || b.title || 'Вам начислена награда'), { reward });
      await logAdmin('grant', a.login, { reward, message: b.message || '' });
      return json({ ok: true }, 200, h);
    }

    if (action === 'balance_set') {
      const a = await accountById(String(b.id || ''));
      if (!a) return json({ error: 'Аккаунт не найден' }, 404, h);
      const field = b.field === 'mycr' ? 'mysr' : b.field === 'fish' ? 'c' : null;
      if (!field) return json({ error: 'Неверное поле' }, 400, h);
      const st = await stateOf(a.id);
      st['musya-clicker'] = st['musya-clicker'] || {};
      st['musya-clicker'][field] = Math.max(0, n(b.value));
      await saveState(a.id, st);
      await syncPlayer(a, st);
      await notify(a.id, 'admin', 'Баланс изменён', `Администратор установил ${field === 'c' ? '🐟 Рыбки' : '💎 $MYCR'}: ${b.value}`);
      await logAdmin('balance_set', a.login, { field, value: n(b.value) });
      return json({ ok: true }, 200, h);
    }

    if (action === 'level_set') {
      const a = await accountById(String(b.id || ''));
      if (!a) return json({ error: 'Аккаунт не найден' }, 404, h);
      const st = setLevel(await stateOf(a.id), n(b.level));
      await saveState(a.id, st);
      await syncPlayer(a, st);
      await notify(a.id, 'admin', 'Уровень Муси изменён', `Новый уровень: ${n(b.level)}`);
      await logAdmin('level_set', a.login, { level: n(b.level) });
      return json({ ok: true }, 200, h);
    }

    /* ===== Блокировки и удаление ===== */
    if (action === 'ban_account' || action === 'unban_account') {
      const a = await accountById(String(b.id || ''));
      if (!a) return json({ error: 'Аккаунт не найден' }, 404, h);
      const banned = action === 'ban_account';
      await patch(`/rest/v1/accounts?id=eq.${encVal(a.id)}`, { banned });
      await logAdmin(banned ? 'ban_account' : 'unban_account', a.login, {});
      return json({ ok: true }, 200, h);
    }

    if (action === 'delete_account') {
      const a = await accountById(String(b.id || ''));
      if (!a) return json({ error: 'Аккаунт не найден' }, 404, h);
      if (a.player_id) {
        await del(`/rest/v1/players?id=eq.${encVal(a.player_id)}`);
        await del(`/rest/v1/guest_state?player_id=eq.${encVal(a.player_id)}`);
      }
      await del(`/rest/v1/accounts?id=eq.${encVal(a.id)}`);
      await logAdmin('delete_account', a.login, {});
      return json({ ok: true }, 200, h);
    }

    /* Гости живут в players, отдельно от accounts — удаление должно работать и для них. */
    if (action === 'delete') {
      const id = String(b.id || '');
      const p = await dbOne(`/rest/v1/players?id=eq.${encVal(id)}&select=*`);
      if (!p) return json({ error: 'Игрок не найден' }, 404, h);
      if (p.account_id) return json({ error: 'Это аккаунт — используйте удаление аккаунта' }, 400, h);
      await del(`/rest/v1/guest_state?player_id=eq.${encVal(id)}`);
      await del(`/rest/v1/players?id=eq.${encVal(id)}`);
      await logAdmin('delete_guest', p.nick || 'Гость', { id });
      return json({ ok: true }, 200, h);
    }

    if (action === 'ban' || action === 'unban') {
      const id = String(b.id || '');
      const p = await dbOne(`/rest/v1/players?id=eq.${encVal(id)}&select=*`);
      if (!p) return json({ error: 'Игрок не найден' }, 404, h);
      if (p.account_id) return json({ error: 'Это аккаунт — используйте блокировку аккаунта' }, 400, h);
      await patch(`/rest/v1/players?id=eq.${encVal(id)}`, { banned: action === 'ban' });
      await logAdmin(action, p.nick || 'Гость', { id });
      return json({ ok: true }, 200, h);
    }

    if (action === 'reset_progress') {
      const a = await accountById(String(b.id || ''));
      if (!a) return json({ error: 'Аккаунт не найден' }, 404, h);
      const old = await stateOf(a.id);
      const prev = old?.['musya-clicker'] || {};
      /* Как и при обнулении игроком: $MYCR и бонус сохраняются. */
      const st: any = { 'musya-clicker': {
        mysr: Math.max(0, n(prev.mysr)),
        rc: Math.min(10, Math.max(0, Math.floor(n(prev.rc)) + 1))
      } };
      await saveState(a.id, st);
      await syncPlayer(a, st);
      await notify(a.id, 'admin', 'Прогресс сброшен', 'Администратор сбросил прогресс аккаунта. $MYCR и бонус обнулений сохранены.');
      await logAdmin('reset_progress', a.login, {});
      return json({ ok: true }, 200, h);
    }

    /* Подарок от администратора — отдельная запись в gifts, которую игрок принимает сам. */
    if (action === 'gift_create') {
      const a = await accountById(String(b.id || ''));
      if (!a) return json({ error: 'Аккаунт не найден' }, 404, h);
      const reward = b.reward;
      if (!reward || !['fish', 'mycr', 'shard', 'soul', 'item', 'case'].includes(reward.kind)) return json({ error: 'Неверная награда' }, 400, h);
      if (n(reward.amount) < 1 || n(reward.amount) > 1e9) return json({ error: 'Неверное количество' }, 400, h);
      const rows = await dbJson('/rest/v1/gifts', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=representation' },
        body: JSON.stringify({
          sender_id: null, sender_name: 'Администратор', receiver_id: a.id,
          reward, message: String(b.message || 'Подарок от администратора').slice(0, 160), status: 'pending'
        })
      });
      const gift = Array.isArray(rows) ? rows[0] : rows;
      await notify(a.id, 'gift', 'Подарок от администратора', String(b.message || 'Загляните в подарки'), { giftId: gift.id, reward, from: 'Администратор' });
      await logAdmin('gift_create', a.login, { reward });
      return json({ ok: true, gift }, 200, h);
    }

    /* ===== Промокоды ===== */
    if (action === 'promo_create') {
      const code = String(b.code || '').trim().toUpperCase();
      if (!/^[A-Z0-9_-]{3,24}$/.test(code)) return json({ error: 'Код: 3–24 латинских буквы, цифры, _ или -' }, 400, h);
      if (!b.reward || !['fish', 'mycr', 'shard', 'soul', 'item', 'case'].includes(b.reward.kind)) return json({ error: 'Неверная награда' }, 400, h);
      const exists = await dbOne(`/rest/v1/promo_codes?code=eq.${encVal(code)}&select=id`);
      if (exists) return json({ error: 'Такой код уже есть' }, 409, h);
      let expires = null;
      if (b.expiresAt) { const d = new Date(b.expiresAt); if (isNaN(d.getTime())) return json({ error: 'Неверная дата' }, 400, h); expires = d.toISOString(); }
      await post('/rest/v1/promo_codes', {
        code, reward: b.reward, max_uses: Math.max(1, Math.min(100000, Math.floor(n(b.maxUses) || 1))),
        uses: 0, expires_at: expires, target_account: b.targetAccount || null, enabled: true, created_by: 'admin'
      });
      await logAdmin('promo_create', code, { reward: b.reward, maxUses: b.maxUses, expiresAt: expires, targetAccount: b.targetAccount || null });
      return json({ ok: true }, 200, h);
    }

    if (action === 'promo_list') {
      const list = await dbJson('/rest/v1/promo_codes?select=*&order=created_at.desc&limit=300');
      return json({ ok: true, list }, 200, h);
    }

    if (action === 'promo_disable') {
      await patch(`/rest/v1/promo_codes?id=eq.${encVal(String(b.id))}`, { enabled: false });
      await logAdmin('promo_disable', String(b.id), {});
      return json({ ok: true }, 200, h);
    }

    /* ===== Объявления ===== */
    if (action === 'announce_create') {
      const title = String(b.title || '').trim().slice(0, 120);
      const bodyText = String(b.body || '').trim().slice(0, 2000);
      if (!title) return json({ error: 'Введите заголовок' }, 400, h);
      const image = typeof b.image === 'string' && b.image.startsWith('data:image/') && b.image.length < 1500000 ? b.image : null;
      const rows = await dbJson('/rest/v1/announcements', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=representation' },
        body: JSON.stringify({ title, body: bodyText, image, created_by: 'admin' })
      });
      const ann = Array.isArray(rows) ? rows[0] : rows;
      let sent = 0;
      if (b.sendAll) sent = await sendToAll(title, bodyText, image, { type: 'announce', announcementId: ann.id });
      await logAdmin('announce_create', title, { sendAll: !!b.sendAll, sent });
      return json({ ok: true, sent }, 200, h);
    }

    if (action === 'announce_list') {
      const list = await dbJson('/rest/v1/announcements?select=*&order=created_at.desc&limit=200');
      return json({ ok: true, list }, 200, h);
    }

    if (action === 'announce_send') {
      const ann = await dbOne(`/rest/v1/announcements?id=eq.${encVal(String(b.id))}&select=*`);
      if (!ann) return json({ error: 'Объявление не найдено' }, 404, h);
      const sent = await sendToAll(ann.title, ann.body, ann.image, { type: 'announce', announcementId: ann.id });
      await logAdmin('announce_send', ann.title, { sent });
      return json({ ok: true, sent }, 200, h);
    }

    if (action === 'announce_delete') {
      await del(`/rest/v1/announcements?id=eq.${encVal(String(b.id))}`);
      await logAdmin('announce_delete', String(b.id), {});
      return json({ ok: true }, 200, h);
    }

    /* ===== Логи ===== */
    if (action === 'logs') {
      const list = await dbJson('/rest/v1/admin_logs?select=*&order=created_at.desc&limit=300');
      return json({ ok: true, list }, 200, h);
    }

    if (action === 'gifts_log') {
      const gifts = await dbJson('/rest/v1/gifts?select=*&order=created_at.desc&limit=300');
      const acc = await dbJson('/rest/v1/accounts?select=id,login,nick&limit=2000');
      return json({ ok: true, gifts, accounts: acc }, 200, h);
    }

    return json({ error: 'unknown action' }, 404, h);
  } catch (e) {
    return json({ error: String(e?.message || e) }, 500, h);
  }
});
