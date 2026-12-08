import { accountCookie, applyGameReward, cookies, cors, dbFetch, dbJson, dbOne, encVal, json, logAdmin, normalizePromoCode, sameSite, secureCookie, sha256, sign, validPromoCode, verifyAny } from '../_shared.ts';
import { censorNick } from '../_profanity.ts';

const NAME = 'musya_admin';
const SALT = 'musya-admin-salt';
const AGE = 60 * 60 * 12;
const LV = [0, 50, 200, 800, 3e3, 1e4, 4e4, 1.5e5, 6e5, 2.5e6, 1e7, 4e7, 1.5e8, 6e8, 2.5e9, 1e10, 4e10, 1.5e11, 6e11, 2.5e12, 1e13, 4e13, 1.5e14, 6e14, 2.5e15, 1e16];

function sessionCookie(req: Request, value: string): string {
  return `${NAME}=${value}; HttpOnly; SameSite=${sameSite(req)}; Path=/; Max-Age=${value ? AGE : 0};${secureCookie(req)}`;
}
const n = (v: any): number => { const x = Number(v); return isFinite(x) ? x : 0; };
/* Максимум награды — только граница безопасного целого числа JS.
   Раньше промокоды и подарки тихо урезались до 1 млрд. */
const MAX_REWARD = Number.MAX_SAFE_INTEGER;
const confirmAdmin = (v: any): boolean => v === true || v === '1' || v === 'true';
/* Награда промокода — те же типы, что и в блоке «Награды». */
function cleanPromoReward(raw: any): any | null {
  const r = raw || {}, kind = String(r.kind || '');
  if (!['fish', 'mycr', 'shard', 'soul', 'case', 'item', 'skin', 'nft', 'pigskin', 'pigequip', 'pigcoin', 'pigcase', 'boost', 'achievement'].includes(kind)) return null;
  const out: any = { kind, amount: Math.max(1, Math.min(MAX_REWARD, Math.floor(n(r.amount) || 1))) };
  if (kind === 'case') {
    out.caseKind = r.caseKind === 'crypto' ? 'crypto' : 'fish';
    out.caseIndex = Math.max(0, Math.min(9, Math.floor(n(r.caseIndex))));
  }
  if (kind === 'item' || kind === 'skin') out.item = Math.max(0, Math.min(26, Math.floor(n(r.item))));
  if (kind === 'pigskin' || kind === 'pigequip') out.item = Math.max(0, Math.min(11, Math.floor(n(r.item))));
  if (kind === 'pigcase') out.item = Math.max(0, Math.min(2, Math.floor(n(r.item))));
  if (kind === 'boost') out.boost = String(r.boost || 'B1').slice(0, 8);
  if (kind === 'achievement') out.achievement = String(r.achievement || 'cl1').slice(0, 32);
  return out;
}
const patch = (path: string, body: any) => dbFetch(path, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }, body: JSON.stringify(body) });
const post = (path: string, body: any, prefer = 'return=minimal') => dbFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Prefer': prefer }, body: JSON.stringify(body) });
const del = (path: string) => dbFetch(path, { method: 'DELETE', headers: { 'Prefer': 'return=minimal' } });

async function notify(accountId: string, type: string, title: string, body: string, data: any = {}) {
  await post('/rest/v1/notifications', { account_id: accountId, type, title, body, data });
}
async function accountById(id: string) {
  return dbOne(`/rest/v1/accounts?id=eq.${encVal(id)}&select=*`);
}
/* Роль берём из базы на каждый запрос: снятие/выдача модератора работает сразу. */
async function adminRole(sess: any): Promise<'admin' | 'moderator' | null> {
  if (!sess?.sub) return null;
  if (sess.sub === 'admin') return 'admin';
  const a = await dbOne(`/rest/v1/accounts?id=eq.${encVal(String(sess.sub))}&select=role,banned,login,pw_ver`);
  if (!a || a.banned) return null;
  if (n(a.pw_ver) !== n(sess.pv)) return null;
  return a.role === 'admin' || a.role === 'moderator' ? a.role : null;
}
async function stateOf(id: string) {
  const r = await dbOne(`/rest/v1/account_state?account_id=eq.${encVal(id)}&select=data`);
  return r?.data || {};
}
const gameLevel = (t: any): number => { let l = 1; for (let i = 1; i < LV.length; i++) { if (n(t) >= LV[i]) l = i + 1; else break } return l };

/* Единая цель управления: зарегистрированный аккаунт или гость. */
async function targetOf(id: string): Promise<any> {
  const acc = await accountById(id);
  if (acc) return { kind: 'account', row: acc, state: await stateOf(acc.id) };
  const pl = await dbOne(`/rest/v1/players?id=eq.${encVal(id)}&select=*`);
  if (!pl) return null;
  const gs = await dbOne(`/rest/v1/guest_state?player_id=eq.${encVal(id)}&select=data`);
  return { kind: 'guest', row: pl, state: gs?.data || {} };
}
async function saveTarget(t: any, st: any): Promise<void> {
  if (t.kind === 'account') return saveState(t.row.id, st);
  await post('/rest/v1/guest_state?on_conflict=player_id', { player_id: t.row.id, data: st, updated_at: new Date().toISOString() }, 'resolution=merge-duplicates,return=minimal');
}
async function syncTarget(t: any, st: any): Promise<void> {
  const main = st?.['musya-clicker'] || {};
  if (t.kind === 'account') return syncPlayer(t.row, st);
  await patch(`/rest/v1/players?id=eq.${encVal(t.row.id)}`, {
    nick: t.row.nick || 'Гость', fish: Math.floor(n(main.c)), mycr: Math.round(n(main.mysr) * 100) / 100,
    level: gameLevel(main.t), achievements: Object.keys((st?.['musya-ach-v1'] || {}).got || {}), last_visit: new Date().toISOString()
  });
}
async function targetNotify(t: any, title: string, body: string, data: any = {}): Promise<boolean> {
  if (t.kind !== 'account') return false;
  await notify(t.row.id, 'admin', title, body, data);
  return true;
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
  /* На телефонах сторонние cookie часто блокируются — дополнительно принимаем
     токен из заголовка, как это уже делает игровая часть. */
  const admin = await verifyAny([req.headers.get('x-musya-session'), ...cookies(req, NAME)]);

  if (action === 'me') {
    const role = await adminRole(admin);
    const a = role && role !== 'admin' ? await accountById(String(admin.sub)) : null;
    return json({ ok: !!role, login: role === 'admin' ? 'admin' : (a?.login || null), role: role || 'player' }, 200, h);
  }

  if (action === 'login') {
    if (req.method !== 'POST') return json({ error: 'method' }, 405, h);
    let body: any = {}; try { body = await req.json(); } catch (_) {}
    const login = String(body.login || ''), password = String(body.password || '');
    const expected = Deno.env.get('ADMIN_PASSWORD_HASH') || '';
    const got = await sha256(SALT + ':' + password);
    if (login === 'admin' && expected && got === expected) {
      const token = await sign({ sub: 'admin', role: 'admin', exp: Date.now() + AGE * 1000 });
      return json({ ok: true, role: 'admin', token }, 200, { ...h, 'Set-Cookie': sessionCookie(req, token) });
    }
    /* Модератор и администратор игры входят своим игровым логином и паролем. */
    const a = await dbOne(`/rest/v1/accounts?login=eq.${encVal(login)}&select=*`);
    if (a && !a.banned && (a.role === 'moderator' || a.role === 'admin')) {
      const pass = await sha256(`${a.login}:${a.salt}:${password}`);
      if (pass === a.pass_hash) {
        const token = await sign({ sub: a.id, role: a.role, login: a.login, pv: n(a.pw_ver), exp: Date.now() + AGE * 1000 });
        return json({ ok: true, role: a.role, token }, 200, { ...h, 'Set-Cookie': sessionCookie(req, token) });
      }
    }
    return json({ error: 'bad credentials' }, 401, h);
  }
  if (action === 'logout') return json({ ok: true }, 200, { ...h, 'Set-Cookie': sessionCookie(req, '') });
  const role = await adminRole(admin);
  if (!role) return json({ error: 'unauthorized' }, 401, h);
  const isAdmin = role === 'admin';
  /* Модератор видит игроков, историю и логи, предупреждает, блокирует по правилам.
     Все операции с балансом, прогрессом, призами, промокодами и удалением — только админу. */
  const MOD_ALLOW = new Set(['list', 'users', 'account_history', 'gifts_log', 'logs', 'promo_list', 'announce_list', 'market_info', 'warn', 'notify_send', 'ban_account', 'unban_account', 'ban', 'unban']);
  if (!isAdmin && !MOD_ALLOW.has(action)) return json({ error: 'forbidden' }, 403, h);

  let b: any = {};
  if (req.method === 'POST') { try { b = await req.json(); } catch (_) {} }
  /* Модератор не может даже открывать карточку администратора — и, тем более,
     блокировать, предупреждать или смотреть его историю. */
  if (!isAdmin && b.id) {
    const target = await accountById(String(b.id));
    if (target && target.role === 'admin') return json({ error: 'Нельзя открывать или изменять аккаунт администратора' }, 403, h);
  }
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
      const acc = await dbJson('/rest/v1/accounts?select=id,login,nick,role,banned,player_id,created_at,last_login,last_seen&order=last_seen.desc&limit=1000');
      const pl = await dbJson('/rest/v1/players?select=id,account_id,nick,fish,mycr,level,achievements,last_visit,banned&order=last_visit.desc&limit=1000');
      /* Полный снимок прогресса — админка видит те же системы, что и игрок */
      const states = await dbJson('/rest/v1/account_state?select=account_id,data&limit=1000');
      const byId = new Map((states || []).map((s: any) => [s.account_id, s.data || {}]));
      /* Гости хранят прогресс отдельно — пульт видит и их данные тоже. */
      const guest = await dbJson('/rest/v1/guest_state?select=player_id,data&limit=1000');
      const byGuest = new Map((guest || []).map((g: any) => [g.player_id, g.data || {}]));
      /* Реферальные связи сразу в сводке — карточка игрока показывает их без лишних запросов. */
      const refs = await dbJson('/rest/v1/referrals?select=*&limit=2000');
      const refNames = new Map<string, string>();
      for (const a of (acc || [])) refNames.set(a.id, censorNick(a.nick || a.login));
      const invBy = new Map<string, any>(), outBy = new Map<string, any[]>();
      for (const r of (refs || [])) {
        const item = { id: r.id, inviter: r.inviter_id, account: r.invitee_account_id, pid: r.invitee_pid, active: !!r.active, activated: !!r.activated, bonus: n(r.bonus_total), createdAt: r.created_at, nick: refNames.get(r.invitee_account_id) || (r.invitee_pid ? 'Гость' : '—') };
        if (r.invitee_account_id) invBy.set(r.invitee_account_id, item);
        if (!outBy.has(r.inviter_id)) outBy.set(r.inviter_id, []);
        outBy.get(r.inviter_id)!.push(item);
      }
      const refFor = (id: string) => ({ inviter: invBy.get(id) || null, referrals: outBy.get(id) || [], bonusTotal: (outBy.get(id) || []).reduce((s: number, r: any) => s + n(r.bonus), 0) });
      return json({ ok: true, accounts: (acc || []).map((a: any) => ({ ...a, nick: censorNick(a.nick || a.login), role: a.role || 'player', state: byId.get(a.id) || {}, ref: refFor(a.id) })), players: (pl || []).map((p: any) => ({ ...p, nick: censorNick(p.nick || 'Гость'), ref: refFor(p.id) })), guestStates: Object.fromEntries(byGuest) }, 200, h);
    }

    /* ===== Ресурсы, уровень и награды (одинаково для гостей и аккаунтов) ===== */
    if (action === 'resource_change') {
      const t = await targetOf(String(b.id || ''));
      if (!t) return json({ error: 'Игрок не найден' }, 404, h);
      const field = String(b.field || ''), mode = String(b.mode || 'add');
      if (!['fish', 'mycr', 'shard', 'soul'].includes(field)) return json({ error: 'Неизвестный ресурс' }, 400, h);
      if (!['add', 'sub', 'set', 'zero'].includes(mode)) return json({ error: 'Неизвестная операция' }, 400, h);
      const st = t.state;
      st['musya-clicker'] = st['musya-clicker'] && typeof st['musya-clicker'] === 'object' ? st['musya-clicker'] : {};
      st['musya-cases-v1'] = st['musya-cases-v1'] && typeof st['musya-cases-v1'] === 'object' ? st['musya-cases-v1'] : {};
      const holder = field === 'shard' ? st['musya-cases-v1'] : st['musya-clicker'];
      const key = field === 'fish' ? 'c' : field === 'mycr' ? 'mysr' : field === 'shard' ? 'shards' : 'souls';
      const cur = n(holder[key]), val = Math.max(0, n(b.value));
      const next = mode === 'zero' ? 0 : mode === 'set' ? val : mode === 'add' ? cur + val : cur - val;
      holder[key] = field === 'mycr' ? Math.round(Math.max(0, next) * 100) / 100 : Math.max(0, Math.floor(next));
      await saveTarget(t, st);
      await syncTarget(t, st);
      await logAdmin('resource_change', String(t.row.login || t.row.nick || ''), { accountId: t.row.id, field, mode, value: holder[key] });
      return json({ ok: true, value: holder[key], state: st }, 200, h);
    }

    if (action === 'level_change') {
      const t = await targetOf(String(b.id || ''));
      if (!t) return json({ error: 'Игрок не найден' }, 404, h);
      const old = t.state && typeof t.state === 'object' ? t.state : {};
      const oldMain = old['musya-clicker'] && typeof old['musya-clicker'] === 'object' ? old['musya-clicker'] : {};
      const cur = gameLevel(oldMain.t);
      const delta = Math.floor(n(b.value));
      const lv = Math.min(LV.length, Math.max(1, b.mode === 'set' ? delta : cur + delta));
      /* Меняем только 총 заработанное (уровень). Все остальные системы и ресурсы
         копируем из текущего снимка без изменений. */
      const st: any = { ...old, ['musya-clicker']: { ...oldMain, t: LV[lv - 1] } };
      await saveTarget(t, st);
      await syncTarget(t, st);
      await logAdmin('level_change', String(t.row.login || t.row.nick || ''), { accountId: t.row.id, level: lv, mode: b.mode || 'delta' });
      return json({ ok: true, level: lv, state: st }, 200, h);
    }

    if (action === 'grant') {
      const t = await targetOf(String(b.id || ''));
      if (!t) return json({ error: 'Игрок не найден' }, 404, h);
      const reward = b.reward;
      if (!reward || !['fish', 'mycr', 'shard', 'soul', 'item', 'skin', 'nft', 'pigskin', 'pigequip', 'pigcoin', 'pigcase', 'case', 'achievement', 'boost'].includes(reward.kind)) return json({ error: 'Неизвестная награда' }, 400, h);
      if (n(reward.amount) > MAX_REWARD) return json({ error: 'Слишком большое количество' }, 400, h);
      applyGameReward(t.state, reward);
      await saveTarget(t, t.state);
      await syncTarget(t, t.state);
      await targetNotify(t, 'Награда от администратора', String(b.message || b.title || 'Вам начислена награда'), { reward });
      await logAdmin('grant', String(t.row.login || t.row.nick || ''), { accountId: t.row.id, reward, message: b.message || '' });
      return json({ ok: true, state: t.state }, 200, h);
    }

    if (action === 'balance_set') {
      const t = await targetOf(String(b.id || ''));
      if (!t) return json({ error: 'Игрок не найден' }, 404, h);
      const field = String(b.field || '');
      if (!['fish', 'mycr', 'shard', 'soul'].includes(field)) return json({ error: 'Неверное поле' }, 400, h);
      const st = t.state;
      st['musya-clicker'] = st['musya-clicker'] && typeof st['musya-clicker'] === 'object' ? st['musya-clicker'] : {};
      st['musya-cases-v1'] = st['musya-cases-v1'] && typeof st['musya-cases-v1'] === 'object' ? st['musya-cases-v1'] : {};
      const holder = field === 'shard' ? st['musya-cases-v1'] : st['musya-clicker'];
      const key = field === 'fish' ? 'c' : field === 'mycr' ? 'mysr' : field === 'shard' ? 'shards' : 'souls';
      holder[key] = Math.max(0, n(b.value));
      await saveTarget(t, st);
      await syncTarget(t, st);
      await logAdmin('balance_set', String(t.row.login || t.row.nick || ''), { accountId: t.row.id, field, value: holder[key] });
      return json({ ok: true, value: holder[key] }, 200, h);
    }

    if (action === 'level_set') {
      const t = await targetOf(String(b.id || ''));
      if (!t) return json({ error: 'Игрок не найден' }, 404, h);
      const old = t.state && typeof t.state === 'object' ? t.state : {};
      const st = setLevel({ ...old }, n(b.level));
      await saveTarget(t, st);
      await syncTarget(t, st);
      await logAdmin('level_set', String(t.row.login || t.row.nick || ''), { accountId: t.row.id, level: n(b.level) });
      return json({ ok: true, state: st }, 200, h);
    }

    /* ===== Выборочный и полный сброс прогресса ===== */
    if (action === 'reset_system') {
      const t = await targetOf(String(b.id || ''));
      if (!t) return json({ error: 'Игрок не найден' }, 404, h);
      const sys = String(b.system || '');
      const allowed = ['cases', 'skills', 'collection', 'achievements', 'board', 'daily', 'mining', 'staking', 'piggy', 'burn', 'market', 'contracts', 'all'];
      if (!allowed.includes(sys)) return json({ error: 'Неизвестная система' }, 400, h);
      const st = t.state;
      st['musya-clicker'] = st['musya-clicker'] && typeof st['musya-clicker'] === 'object' ? st['musya-clicker'] : {};
      const main = st['musya-clicker'];
      if (sys === 'all') {
        const mycr = n(main.mysr), rc = n(main.rc);
        Object.keys(st).forEach(k => delete st[k]);
        st['musya-clicker'] = { c: 0, t: 0, u: {}, m: [], s: [0], sel: 0, cb: [], mysr: mycr, rc, resetAt: Date.now(), at: Date.now() };
        if (t.kind === 'account' && t.row.player_id) await del(`/rest/v1/guest_state?player_id=eq.${encVal(t.row.player_id)}`);
      } else if (sys === 'cases') st['musya-cases-v1'] = { shards: 0, pity: 0, lv: {}, cp: {}, hist: [] };
      else if (sys === 'skills') st['musya-skills-v1'] = { nodes: {}, spent: 0 };
      else if (sys === 'collection') {
        main.s = [0]; main.sel = 0;
        st['musya-cases-v1'] = st['musya-cases-v1'] || {};
        st['musya-cases-v1'].lv = {};
      }
      else if (sys === 'achievements') st['musya-ach-v1'] = { st: {}, got: {} };
      else if (sys === 'board') st['musya-board-v1'] = { rows: [], sort: 'fish' };
      else if (sys === 'daily') st['musya-daily-v1'] = { day: '', tasks: [], done: [], base: {}, streak: 0, lastDone: '', maxCombo: 0 };
      else if (sys === 'mining') st['musya-mining-v1'] = { last: 0, total: 0, up: {} };
      else if (sys === 'staking') delete st['musya-staking-v1'];
      else if (sys === 'piggy') st['musya-piggy-v1'] = { earned: 0, deposits: [], skin: 0, skins: [0], cases: {}, migrated: 1 };
      else if (sys === 'burn') st['musya-burn-v1'] = { total: 0, lv: { click: 0, pass: 0 } };
      else if (sys === 'market') st['musya-market-v1'] = { p: [], price: 1, orders: [], pos: { amt: 0, avg: 0 }, stats: { trades: 0, pnl: 0, best: 0, worst: 0 }, eq: [], log: [] };
      else if (sys === 'contracts') st['musya-contracts-v1'] = { generatedAt: 0, nextAt: 0, items: [] };
      await saveTarget(t, st);
      await syncTarget(t, st);
      await targetNotify(t, 'Прогресс изменён', `Администратор сбросил: ${sys === 'all' ? 'весь прогресс' : sys}`);
      await logAdmin('reset_system', String(t.row.login || t.row.nick || ''), { accountId: t.row.id, system: sys });
      return json({ ok: true, state: st }, 200, h);
    }

    /* ===== Личные сообщения и предупреждения ===== */
    if (action === 'warn' || action === 'notify_send') {
      const t = await targetOf(String(b.id || ''));
      if (!t) return json({ error: 'Игрок не найден' }, 404, h);
      if (t.kind !== 'account') return json({ error: 'У гостя нет аккаунта — уведомление можно отправить только после регистрации' }, 400, h);
      const title = action === 'warn' ? '⚠️ Предупреждение от администратора' : String(b.title || 'Сообщение от администратора').slice(0, 120);
      const text = String(b.message || b.body || '').slice(0, 1000);
      if (!text) return json({ error: 'Введите текст сообщения' }, 400, h);
      await notify(t.row.id, action === 'warn' ? 'warning' : 'admin', title, text);
      await logAdmin(action, String(t.row.login || t.row.nick || ''), { accountId: t.row.id, message: text });
      return json({ ok: true }, 200, h);
    }

    if (action === 'account_history') {
      const id = String(b.id || '');
      const t = await targetOf(id);
      if (!t) return json({ error: 'Игрок не найден' }, 404, h);
      const logs = await dbJson('/rest/v1/admin_logs?select=*&order=created_at.desc&limit=500');
      const names = [id, String(t.row.login || ''), String(t.row.nick || '')].filter(Boolean).map(x => x.toLowerCase());
      const adminList = (logs || []).filter((x: any) => {
        const s = JSON.stringify(x).toLowerCase();
        return names.some(name => s.includes(name));
      });
      /* Принятые и отклонённые подарки тоже часть истории аккаунта. */
      const giftRows = await dbJson(`/rest/v1/gifts?select=*&receiver_id=eq.${encVal(id)}&limit=100`);
      const giftList = (giftRows || []).filter((g: any) => g.status === 'accepted' || g.status === 'declined').map((g: any) => ({
        id: g.id,
        action: g.status === 'accepted' ? 'player_gift_accepted' : 'player_gift_declined',
        target: String(t.row.login || t.row.nick || ''),
        details: { reward: g.reward, from: g.sender_name || '' },
        created_at: g.accepted_at || g.created_at
      }));
      const list = [...adminList, ...giftList].sort((a: any, b: any) => String(b.created_at).localeCompare(String(a.created_at)));
      return json({ ok: true, list }, 200, h);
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

    if (action === 'set_role') {
      const a = await accountById(String(b.id || ''));
      if (!a) return json({ error: 'Аккаунт не найден' }, 404, h);
      const next = String(b.role || '');
      if (next !== 'player' && next !== 'moderator') return json({ error: 'Неизвестная роль' }, 400, h);
      if (a.login === 'admin' || a.role === 'admin') return json({ error: 'Роль администратора недоступна для изменения' }, 400, h);
      await patch(`/rest/v1/accounts?id=eq.${encVal(a.id)}`, { role: next });
      await logAdmin('set_role', a.login, { role: next });
      return json({ ok: true, role: next }, 200, h);
    }

    /* ===== Ник и пароль аккаунта — только полный администратор ===== */
    if (action === 'account_set_nick') {
      const a = await accountById(String(b.id || ''));
      if (!a || !a.login) return json({ error: 'Аккаунт не найден' }, 404, h);
      const nick = String(b.nick || '').trim();
      if (nick.length < 2 || nick.length > 24) return json({ error: 'Ник должен быть от 2 до 24 символов' }, 400, h);
      if (!/^[A-Za-zА-Яа-яЁё0-9 _-]+$/.test(nick) || /^\s|\s$/.test(nick)) return json({ error: 'В нике можно использовать только буквы, цифры, пробел, _ и -' }, 400, h);
      if (censorNick(nick) !== nick) return json({ error: 'Ник содержит запрещённые слова' }, 400, h);
      const all = await dbJson('/rest/v1/accounts?select=id,nick&limit=1000');
      const taken = (all || []).some((x: any) => x.id !== a.id && String(x.nick || '').trim().toLowerCase() === nick.toLowerCase());
      if (taken) return json({ error: 'Этот ник уже занят другим игроком' }, 409, h);
      const old = a.nick || '';
      await patch(`/rest/v1/accounts?id=eq.${encVal(a.id)}`, { nick });
      if (a.player_id) await patch(`/rest/v1/players?id=eq.${encVal(a.player_id)}`, { nick });
      await logAdmin('set_nick', a.login, { accountId: a.id, from: old, to: nick });
      await notify(a.id, 'system', 'Ник изменён', `Администратор изменил ваш ник на «${nick}».`);
      return json({ ok: true, nick, login: a.login }, 200, h);
    }

    if (action === 'account_set_password') {
      const a = await accountById(String(b.id || ''));
      if (!a || !a.login) return json({ error: 'Аккаунт не найден' }, 404, h);
      const pass = String(b.password || '');
      if (pass.length < 6 || pass.length > 128) return json({ error: 'Пароль должен быть от 6 до 128 символов' }, 400, h);
      if (!confirmAdmin(b.confirm)) return json({ error: 'Подтвердите смену пароля' }, 400, h);
      const hash = await sha256(`${a.login}:${a.salt}:${pass}`);
      await patch(`/rest/v1/accounts?id=eq.${encVal(a.id)}`, {
        pass_hash: hash, pw_ver: n(a.pw_ver) + 1, password_changed_at: new Date().toISOString()
      });
      await logAdmin('set_password', a.login, { accountId: a.id });
      await notify(a.id, 'warning', 'Пароль изменён', 'Пароль был изменён. Войдите заново с новым паролем.');
      return json({ ok: true, changed: true }, 200, h);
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
      if (!reward || !['fish', 'mycr', 'shard', 'soul', 'item', 'skin', 'nft', 'pigskin', 'pigequip', 'pigcoin', 'pigcase', 'case'].includes(reward.kind)) return json({ error: 'Неверная награда' }, 400, h);
      if (n(reward.amount) < 1 || n(reward.amount) > MAX_REWARD) return json({ error: 'Неверное количество' }, 400, h);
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
      const code = normalizePromoCode(b.code);
      if (!validPromoCode(code)) return json({ error: 'Код: 3–24 символа — русские или латинские буквы, цифры, _ или -' }, 400, h);
      const reward = cleanPromoReward(b.reward);
      if (!reward) return json({ error: 'Неверная награда' }, 400, h);
      const exists = await dbOne(`/rest/v1/promo_codes?code=eq.${encVal(code)}&select=id`);
      if (exists) return json({ error: 'Такой код уже есть' }, 409, h);
      let expires = null;
      if (b.expiresAt) { const d = new Date(b.expiresAt); if (isNaN(d.getTime())) return json({ error: 'Неверная дата' }, 400, h); expires = d.toISOString(); }
      await post('/rest/v1/promo_codes', {
        code, reward, max_uses: Math.max(1, Math.min(100000, Math.floor(n(b.maxUses) || 1))),
        uses: 0, expires_at: expires, target_account: b.targetAccount || null, enabled: true, created_by: 'admin'
      });
      await logAdmin('promo_create', code, { reward, maxUses: b.maxUses, expiresAt: expires, targetAccount: b.targetAccount || null });
      return json({ ok: true }, 200, h);
    }

    if (action === 'promo_list') {
      const list = await dbJson('/rest/v1/promo_codes?select=*&order=created_at.desc&limit=300');
      return json({ ok: true, list }, 200, h);
    }

    if (action === 'promo_disable' || action === 'promo_enable') {
      const p = await dbOne(`/rest/v1/promo_codes?id=eq.${encVal(String(b.id))}&select=id,code,enabled`);
      if (!p) return json({ error: 'Промокод не найден' }, 404, h);
      const enabled = action === 'promo_enable';
      await patch(`/rest/v1/promo_codes?id=eq.${encVal(String(b.id))}`, { enabled });
      await logAdmin(enabled ? 'promo_enable' : 'promo_disable', p.code, {});
      return json({ ok: true, enabled }, 200, h);
    }

    if (action === 'promo_update') {
      const p = await dbOne(`/rest/v1/promo_codes?id=eq.${encVal(String(b.id))}&select=*`);
      if (!p) return json({ error: 'Промокод не найден' }, 404, h);
      const code = normalizePromoCode(b.code);
      if (!validPromoCode(code)) return json({ error: 'Код: 3–24 символа — русские или латинские буквы, цифры, _ или -' }, 400, h);
      const dup = await dbOne(`/rest/v1/promo_codes?code=eq.${encVal(code)}&select=id`);
      if (dup && dup.id !== p.id) return json({ error: 'Такой код уже занят' }, 409, h);
      const reward = cleanPromoReward(b.reward);
      if (!reward) return json({ error: 'Неверная награда' }, 400, h);
      const maxUses = Math.max(1, Math.min(100000, Math.floor(n(b.maxUses) || 1)));
      if (maxUses < n(p.uses)) return json({ error: `Лимит не может быть меньше уже использованных (${n(p.uses)})` }, 400, h);
      let expires = null;
      if (b.expiresAt) { const d = new Date(b.expiresAt); if (isNaN(d.getTime())) return json({ error: 'Неверная дата' }, 400, h); expires = d.toISOString(); }
      await patch(`/rest/v1/promo_codes?id=eq.${encVal(String(b.id))}`, {
        code, reward, max_uses: maxUses, expires_at: expires, target_account: b.targetAccount || null
      });
      await logAdmin('promo_update', code, { from: p.code, reward, maxUses, expiresAt: expires, targetAccount: b.targetAccount || null, used: n(p.uses) });
      return json({ ok: true }, 200, h);
    }

    if (action === 'promo_delete') {
      const p = await dbOne(`/rest/v1/promo_codes?id=eq.${encVal(String(b.id))}&select=id,code`);
      if (!p) return json({ error: 'Промокод не найден' }, 404, h);
      if (!confirmAdmin(b.confirm)) return json({ error: 'Подтвердите удаление' }, 400, h);
      await del('/rest/v1/promo_uses?code_id=eq.' + encVal(p.id));
      await del(`/rest/v1/promo_codes?id=eq.${encVal(p.id)}`);
      await logAdmin('promo_delete', p.code, {});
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
    if (action === 'market_info') {
      const m = await dbOne('/rest/v1/market_state?id=eq.1&select=*');
      const logs = await dbJson('/rest/v1/anticlick_logs?select=*&order=created_at.desc&limit=100');
      return json({
        ok: true,
        market: { price: n(m?.price) || 1, buyVolume: n(m?.buy_volume), sellVolume: n(m?.sell_volume), history: m?.history || [], updatedAt: m?.updated_at },
        anticlick: logs || []
      }, 200, h);
    }

    if (action === 'logs') {
      const list = await dbJson('/rest/v1/admin_logs?select=*&order=created_at.desc&limit=300');
      return json({ ok: true, list }, 200, h);
    }

    if (action === 'gifts_log') {
      const gifts = await dbJson('/rest/v1/gifts?select=*&order=created_at.desc&limit=300');
      const acc = await dbJson('/rest/v1/accounts?select=id,login,nick&limit=2000');
      return json({ ok: true, gifts, accounts: acc }, 200, h);
    }

    /* ===== Рефералы: админ видит и разрывает связи ===== */
    if (action === 'ref_admin_unbind') {
      const target = await accountById(String(b.id || ''));
      if (!target) return json({ error: 'Аккаунт не найден' }, 404, h);
      const row = await dbOne(`/rest/v1/referrals?invitee_account_id=eq.${encVal(target.id)}&active=eq.true&select=*`);
      if (!row) return json({ error: 'Активной реферальной связи нет' }, 404, h);
      await patch(`/rest/v1/referrals?id=eq.${encVal(row.id)}`, { active: false, closed_at: new Date().toISOString() });
      await notify(target.id, 'referral', 'Реферальная связь разорвана', 'Администратор отвязал вас от реферала. Бонусы создателю больше не начисляются.');
      const inviter = await accountById(row.inviter_id);
      if (inviter) await notify(inviter.id, 'referral', 'Реферал отвязан', 'Администратор разорвал связь с вашим рефералом.');
      await logAdmin('ref_admin_unbind', target.login, { accountId: target.id, inviter: row.inviter_id });
      return json({ ok: true }, 200, h);
    }

    if (action === 'ref_admin_remove') {
      const target = await accountById(String(b.id || ''));
      if (!target) return json({ error: 'Аккаунт не найден' }, 404, h);
      const row = await dbOne(`/rest/v1/referrals?id=eq.${encVal(String(b.refid || ''))}&inviter_id=eq.${encVal(target.id)}&select=*`);
      if (!row) return json({ error: 'Реферал не найден' }, 404, h);
      await patch(`/rest/v1/referrals?id=eq.${encVal(row.id)}`, { active: false, closed_at: new Date().toISOString() });
      if (row.invitee_account_id) await notify(row.invitee_account_id, 'referral', 'Реферальная связь удалена', 'Администратор удалил вас из списка рефералов. Вы можете продолжить играть как обычно.');
      await logAdmin('ref_admin_remove', target.login, { accountId: target.id, invitee: row.invitee_account_id });
      return json({ ok: true }, 200, h);
    }

    return json({ error: 'unknown action' }, 404, h);
  } catch (e) {
    return json({ error: String(e?.message || e) }, 500, h);
  }
});
