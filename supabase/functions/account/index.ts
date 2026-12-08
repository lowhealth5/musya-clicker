import { accountCookie, accountSession, applyGameReward, cookies, cors, dbFetch, dbJson, dbOne, encVal, json, logAdmin, normalizePromoCode, sameSite, secureCookie, sha256, sign, verifyAny } from '../_shared.ts';
import { censorNick } from '../_profanity.ts';

/* Аккаунты игроков: регистрация, вход, облачный прогресс, уведомления,
   подарки и промокоды. Все награды начисляются здесь, на сервере. */

const K_MAIN = 'musya-clicker';
const K_CASES = 'musya-cases-v1';
const K_SKILLS = 'musya-skills-v1';
const K_MINE = 'musya-mining-v1';
const K_BURN = 'musya-burn-v1';
const TOTAL_SKINS = 27;
const GIFT_LEVEL = 10;
const MAX_STATE = 900000;
const RESET_CAP = 10; // максимум +50% к покупке $MYCR
const MAX_REWARD = Number.MAX_SAFE_INTEGER; // награды админки не урезаем до 1 млрд

const num = (v: any): number => { const n = Number(v); return isFinite(n) ? n : 0; };
const LV = [0, 50, 200, 800, 3e3, 1e4, 4e4, 1.5e5, 6e5, 2.5e6, 1e7, 4e7, 1.5e8, 6e8, 2.5e9, 1e10, 4e10, 1.5e11, 6e11, 2.5e12, 1e13, 4e13, 1.5e14, 6e14, 2.5e15, 1e16];
const gameLevel = (total: any): number => { let l = 1; for (let i = 1; i < LV.length; i++) { if (num(total) >= LV[i]) l = i + 1; else break } return l };

function cleanState(raw: any): any {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const s: any = {};
  for (const k of Object.keys(raw)) {
    const v = raw[k];
    /* Снимок состоит только из объектов: строка/массив/null в одном поле
       раньше роняли вход и загрузку прогресса целиком. */
    if (k.length > 60 || !v || typeof v !== 'object' || Array.isArray(v)) continue;
    s[k] = v;
  }
  if (JSON.stringify(s).length > MAX_STATE) throw new Error('Слишком большой прогресс');
  return s;
}

/* Старые или повреждённые снимки в базе не должны ронять загрузку аккаунта:
   оставляем только обычные объекты, всё остальное заменяем значениями по умолчанию. */
function safeStateData(raw: any): any {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: any = {};
  for (const k of Object.keys(raw)) {
    if (k.length > 60) continue;
    const v = raw[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) out[k] = v;
  }
  return out;
}

function mergeGuestState(base: any, sources: any[]): any {
  const list = sources.filter(s => s && typeof s === 'object' && Object.keys(s).length);
  if (!list.length) return null;
  const before = JSON.stringify(base);
  const has = (v: any) => v !== undefined && v !== null;
  /* Если значения нет ни в аккаунте, ни в госте — поле НЕ создаём, иначе
     снимок менялся бы при каждом запросе и страница перезагружалась бы вечно. */
  const mx = (a: any, b: any) => (!has(a) && !has(b)) ? undefined : Math.max(num(a), num(b));
  const setMax = (o: any, k: string, v: any) => { const x = mx(o[k], v); if (x !== undefined) o[k] = x };
  const mergeMap = (dst: any, src: any) => {
    if (!has(dst) && !has(src)) return undefined;
    const d = dst && typeof dst === 'object' ? dst : {};
    Object.keys(src || {}).forEach(k => setMax(d, k, src[k]));
    return d;
  };
  const bm = has(base[K_MAIN]) ? base[K_MAIN] : (base[K_MAIN] = {});
  const bc = has(base[K_CASES]) ? base[K_CASES] : (base[K_CASES] = {});
  const ba = has(base['musya-ach-v1']) ? base['musya-ach-v1'] : (base['musya-ach-v1'] = {});
  const bs = has(base[K_SKILLS]) ? base[K_SKILLS] : (base[K_SKILLS] = {});
  const bg = has(base[K_MINE]) ? base[K_MINE] : (base[K_MINE] = {});
  const bn = has(base[K_BURN]) ? base[K_BURN] : (base[K_BURN] = {});
  if (!has(ba.got)) ba.got = {};
  if (!has(ba.st)) ba.st = {};
  if (!has(bs.nodes)) bs.nodes = {};
  if (!has(bg.up)) bg.up = {};
  if (!has(bn.lv)) bn.lv = {};

  list.forEach(guest => {
    const gm = guest[K_MAIN] || {};
    ['c', 't', 'mysr', 'souls'].forEach(k => setMax(bm, k, gm[k]));
    if (has(gm.s) || has(bm.s)) {
      const skins = Array.isArray(bm.s) ? bm.s : [];
      (Array.isArray(gm.s) ? gm.s : []).forEach((i: any) => { if (!skins.includes(i)) skins.push(i) });
      bm.s = skins;
    }
    const gc = guest[K_CASES] || {};
    setMax(bc, 'shards', gc.shards);
    setMax(bc, 'pity', gc.pity);
    ['lv', 'cp'].forEach(k => { const m = mergeMap(bc[k], gc[k]); if (m !== undefined) bc[k] = m });
    const ga = guest['musya-ach-v1'] || {};
    Object.keys(ga.got || {}).forEach(k => { ba.got[k] = 1 });
    const am = mergeMap(ba.st, ga.st); if (am !== undefined) ba.st = am;
    const gs = guest[K_SKILLS] || {};
    const sm = mergeMap(bs.nodes, gs.nodes); if (sm !== undefined) bs.nodes = sm;
    setMax(bs, 'spent', gs.spent);
    const gg = guest[K_MINE] || {};
    setMax(bg, 'total', gg.total);
    const gum = mergeMap(bg.up, gg.up); if (gum !== undefined) bg.up = gum;
    const gb = guest[K_BURN] || {};
    setMax(bn, 'total', gb.total);
    const blm = mergeMap(bn.lv, gb.lv); if (blm !== undefined) bn.lv = blm;
    Object.keys(guest).forEach(k => { if (base[k] === undefined) base[k] = guest[k] });
  });
  return JSON.stringify(base) === before ? null : base;
}

async function loadState(id: string): Promise<{ data: any; updated_at: string }> {
  const row = await dbOne(`/rest/v1/account_state?account_id=eq.${encVal(id)}&select=data,updated_at`);
  return { data: safeStateData(row?.data), updated_at: row?.updated_at || new Date(0).toISOString() };
}

async function saveState(id: string, data: any): Promise<string> {
  const at = new Date().toISOString();
  await dbFetch('/rest/v1/account_state', {
    method: 'POST',
    headers: { 'Prefer': 'resolution=merge-duplicates,return=minimal', 'Content-Type': 'application/json' },
    body: JSON.stringify({ account_id: id, data, updated_at: at })
  });
  return at;
}

/* ===== Общий рынок $MYCR: цена, объёмы и история хранятся в одной строке БД ===== */
const MKT_MIN = 0.3, MKT_MAX = 5, MKT_TAU = 600000; // 10 минут затухания объёмов
const clampPrice = (p: number) => Math.max(MKT_MIN, Math.min(MKT_MAX, p));
async function marketRow(): Promise<any> {
  let r = await dbOne('/rest/v1/market_state?id=eq.1&select=*');
  if (!r) {
    await dbFetch('/rest/v1/market_state', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Prefer': 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ id: 1 })
    });
    r = await dbOne('/rest/v1/market_state?id=eq.1&select=*');
  }
  return r || { id: 1, price: 1, buy_volume: 0, sell_volume: 0, history: [], last_drift_at: new Date().toISOString() };
}
async function saveMarket(m: any): Promise<void> {
  await dbFetch('/rest/v1/market_state?id=eq.1', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' },
    body: JSON.stringify({
      price: m.price, buy_volume: m.buy_volume, sell_volume: m.sell_volume,
      history: m.history || [], last_drift_at: m.last_drift_at, updated_at: new Date().toISOString()
    })
  });
}
function decayMarket(m: any): void {
  const now = Date.now(), prev = Date.parse(m.updated_at || new Date().toISOString()) || now;
  const decay = Math.exp(-Math.max(0, now - prev) / MKT_TAU);
  m.buy_volume = num(m.buy_volume) * decay;
  m.sell_volume = num(m.sell_volume) * decay;
  m.price = clampPrice(num(m.price) || 1);
  m.history = Array.isArray(m.history) ? m.history.slice(-180) : [];
}
async function tickMarket(m: any, drift: boolean): Promise<any> {
  decayMarket(m);
  const now = Date.now();
  if (drift && now - Date.parse(m.last_drift_at || 0) > 30000) {
    /* Естественное колебание заметно слабее влияний игроков. */
    m.price = clampPrice(m.price * (1 + (Math.random() - .5) * .004));
    m.last_drift_at = new Date(now).toISOString();
    m.history.push([now, Math.round(m.price * 100000) / 100000]);
    m.history = m.history.slice(-180);
    await saveMarket(m);
  }
  /* Опросы market_get идут каждые 2,5 с у каждого игрока: если писать цену
     на каждый опрос, свежая сделка могла откатиться старой записью. */
  return m;
}
const marketView = (m: any) => ({
  ok: true, price: m.price, buyVolume: m.buy_volume, sellVolume: m.sell_volume,
  history: m.history || [], updatedAt: m.updated_at
});

/* Атомарное изменение: если статус уже изменился — вернётся пустой список. */
async function claimRow(path: string, body: any): Promise<any[]> {
  const rows = await dbJson(path, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'Prefer': 'return=representation' },
    body: JSON.stringify(body)
  });
  return Array.isArray(rows) ? rows : (rows ? [rows] : []);
}

async function deleteRows(path: string): Promise<void> {
  try { await dbFetch(path, { method: 'DELETE', headers: { 'Prefer': 'return=minimal' } }); } catch (_) {}
}

const levelOf = (st: any, fallback: any): number => Math.max(gameLevel(st?.[K_MAIN]?.t), num(fallback));

/* После обнуления старые локальные/гостевые снимки не должны вернуть прогресс
   обратно через вход или загрузку. Пропускаем только снимки, которые знают
   о этом обнулении (в них есть такой же или более свежий resetAt). */
function afterReset(base: any, candidates: any[]): any[] {
  const at = Number(base?.[K_MAIN]?.resetAt) || 0;
  if (!at) return candidates;
  return candidates.filter(s => s && Number(s?.[K_MAIN]?.resetAt) >= at);
}

async function getAccount(req: Request): Promise<any> {
  const sess = await accountSession(req);
  if (!sess?.sub) return null;
  const a = await dbOne(`/rest/v1/accounts?id=eq.${encVal(String(sess.sub))}&select=*`);
  if (!a || a.banned) return null;
  await touchSeen(a.id);
  return a;
}

async function playerId(req: Request): Promise<string | null> {
  /* Несколько копий musya_pid и битые значения больше не ломают запрос:
     берём первый валидный токен, иначе создадим нового гостя. */
  const v = await verifyAny(cookies(req, 'musya_pid'));
  return v?.id ? String(v.id) : null;
}

async function guestState(req: Request): Promise<any> {
  const pid = await playerId(req);
  if (!pid) return null;
  const r = await dbOne(`/rest/v1/guest_state?player_id=eq.${encVal(pid)}&select=data`);
  return r?.data || null;
}

async function touchSeen(id: string): Promise<void> {
  try {
    await dbFetch(`/rest/v1/accounts?id=eq.${encVal(id)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' },
      body: JSON.stringify({ last_seen: new Date().toISOString() })
    });
  } catch (_) {}
}

async function syncPlayer(a: any, st: any): Promise<void> {
  const main = st?.[K_MAIN] || {};
  const body: any = {
    nick: String(a.nick || 'Гость').slice(0, 40),
    fish: Math.floor(num(main.c)),
    mycr: Math.round(num(main.mysr) * 100) / 100,
    level: gameLevel(main.t),
    last_visit: new Date().toISOString(),
    account_id: a.id
  };
  try {
    if (a.player_id) {
      await dbFetch(`/rest/v1/players?id=eq.${encVal(a.player_id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }, body: JSON.stringify(body) });
    } else {
      const pid = crypto.randomUUID();
      await dbFetch('/rest/v1/players', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }, body: JSON.stringify({ id: pid, ...body }) });
      await dbFetch(`/rest/v1/accounts?id=eq.${encVal(a.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }, body: JSON.stringify({ player_id: pid }) });
    }
  } catch (_) {}
}

async function notify(accountId: string, type: string, title: string, body: string, data: any = {}, image: string | null = null): Promise<void> {
  await dbFetch('/rest/v1/notifications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' },
    body: JSON.stringify({ account_id: accountId, type, title, body, data, image, is_read: false })
  });
}

/* ===== Реферальная программа ===== */
const REF_FISH = 10000, REF_MYCR = 5, REF_SHARD = 50;
const REF_INV_FISH = 5000, REF_INV_MYCR = 2, REF_MIN_CLICKS = 10;
const REF_URL = 'https://lowhealth5.github.io/musya-clicker/?ref=';

async function refActiveRow(accountId: string): Promise<any> {
  return dbOne(`/rest/v1/referrals?invitee_account_id=eq.${encVal(accountId)}&active=eq.true&select=*`);
}
async function refInfoFor(accountId: string): Promise<any> {
  const mine = await dbJson('/rest/v1/referrals?inviter_id=eq.' + encVal(accountId) + '&select=*&order=created_at.desc&limit=200');
  const inv = await refActiveRow(accountId);
  let inviter: any = null;
  if (inv?.inviter_id) {
    const a = await dbOne(`/rest/v1/accounts?id=eq.${encVal(inv.inviter_id)}&select=id,login,nick`);
    if (a) inviter = { id: a.id, login: a.login, nick: censorNick(a.nick || a.login) };
  }
  const ids: string[] = [];
  for (const r of (mine || [])) if (r.invitee_account_id) ids.push(r.invitee_account_id);
  const names = new Map<string, string>();
  if (ids.length) {
    const accs = await dbJson('/rest/v1/accounts?id=in.(' + ids.join(',') + ')&select=id,login,nick');
    for (const a of (accs || [])) names.set(a.id, censorNick(a.nick || a.login));
  }
  return {
    ok: true,
    code: accountId,
    url: REF_URL + encodeURIComponent(accountId),
    inviter,
    referralId: inv?.id || null,
    referrals: (mine || []).map((r: any) => ({
      id: r.id, accountId: r.invitee_account_id, nick: names.get(r.invitee_account_id) || 'Гость',
      active: !!r.active, activated: !!r.activated, bonus: num(r.bonus_total), createdAt: r.created_at
    })),
    bonusTotal: (mine || []).reduce((a: number, r: any) => a + num(r.bonus_total), 0)
  };
}
async function activateReferrals(accountId: string, st: any): Promise<boolean> {
  const clicks = num(st?.['musya-ach-v1']?.st?.clicks);
  if (clicks < REF_MIN_CLICKS) return false;
  let paid = false;
  const rows = await dbJson('/rest/v1/referrals?invitee_account_id=eq.' + encVal(accountId) + '&active=eq.true&activated=eq.false&select=*');
  for (const r of (rows || [])) {
    const inviter = await dbOne(`/rest/v1/accounts?id=eq.${encVal(r.inviter_id)}&select=id,login,nick`);
    if (!inviter) continue;
    const inviterState = (await loadState(inviter.id)).data;
    applyGameReward(inviterState, { kind: 'fish', amount: REF_FISH });
    applyGameReward(inviterState, { kind: 'mycr', amount: REF_MYCR });
    applyGameReward(inviterState, { kind: 'shard', amount: REF_SHARD });
    await saveState(inviter.id, inviterState);
    await syncPlayer(inviter, inviterState);
    applyGameReward(st, { kind: 'fish', amount: REF_INV_FISH });
    applyGameReward(st, { kind: 'mycr', amount: REF_INV_MYCR });
    await dbFetch(`/rest/v1/referrals?id=eq.${encVal(r.id)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' },
      body: JSON.stringify({ activated: true, activated_at: new Date().toISOString(), bonus_paid: true, bonus_total: REF_FISH + REF_MYCR + REF_SHARD })
    });
    await notify(inviter.id, 'referral', 'Новый активный реферал', censorNick((await dbOne(`/rest/v1/accounts?id=eq.${encVal(accountId)}&select=nick,login`) || {}).nick || 'Игрок') + ' начал играть. Бонус: ' + REF_FISH + ' 🐟, ' + REF_MYCR + ' $MYCR, ' + REF_SHARD + ' 🪙', { kind: 'referral' });
    await notify(accountId, 'referral', 'Бонус за приглашение', 'Вы получили ' + REF_INV_FISH + ' 🐟 и ' + REF_INV_MYCR + ' $MYCR за активность у пригласившего', { kind: 'referral' });
    await logAdmin('ref_activate', inviter.login, { accountId: inviter.id, invitee: accountId, bonus: REF_FISH + REF_MYCR + REF_SHARD });
    paid = true;
  }
  return paid;
}

function publicAccount(a: any) {
  return { id: a.id, login: a.login, nick: censorNick(a.nick || a.login), role: a.role || 'player', banned: !!a.banned, playerId: a.player_id || '', anticlickBannedUntil: a.anticlick_banned_until || null, createdAt: a.created_at };
}

Deno.serve(async (req: Request) => {
  const h = cors(req);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
  const action = new URL(req.url).searchParams.get('action') || 'me';
  let body: any = {};
  if (req.method === 'POST') { try { body = await req.json(); } catch (_) {} }
  /* Смена пароля админом увеличивает pw_ver — все ранее выданные токены перестают подходить. */
  if (!['login', 'register', 'logout', 'guest_clear', 'leaderboard', 'market_get', 'market_trade', 'anticlick'].includes(action)) {
    const sess = await accountSession(req);
    if (sess?.sub && sess.sub !== 'admin') {
      const a = await dbOne(`/rest/v1/accounts?id=eq.${encVal(String(sess.sub))}&select=pw_ver`);
      if (a && num(a.pw_ver) !== num(sess.pv)) {
        return json({ error: 'Пароль был изменён. Войдите заново с новым паролем', password_changed: true }, 401, h);
      }
    }
  }

  try {
    if (action === 'me') {
      const a = await getAccount(req);
      if (!a) return json({ ok: false, account: null }, 200, h);
      const token = await sign({ sub: a.id, pv: num(a.pw_ver), exp: Date.now() + 30 * 86400000 });
      return json({ ok: true, account: publicAccount(a), token }, 200, h);
    }

    if (action === 'register' || action === 'login') {
      const login = String(body.login || '').trim();
      const pass = String(body.password || '');
      if (!/^[A-Za-zА-Яа-яЁё0-9_-]{3,24}$/.test(login)) return json({ error: 'Неверный логин (3–24 символа)' }, 400, h);
      if (pass.length < 6 || pass.length > 128) return json({ error: 'Пароль от 6 до 128 символов' }, 400, h);
      const existing = await dbOne(`/rest/v1/accounts?login=eq.${encVal(login)}&select=id`);
      if (action === 'register') {
        if (existing) return json({ error: 'Этот логин уже занят' }, 409, h);
        const salt = [...new Uint8Array(crypto.getRandomValues(new Uint8Array(16)))].map(x => x.toString(16).padStart(2, '0')).join('');
        const hash = await sha256(`${login}:${salt}:${pass}`);
        const rows = await dbJson('/rest/v1/accounts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Prefer': 'return=representation' },
          body: JSON.stringify({ login, nick: String(body.nick || login).slice(0, 24) || login, pass_hash: hash, salt, player_id: await playerId(req) })
        });
        const a = Array.isArray(rows) ? rows[0] : rows;
        const st = cleanState(body.state);
        /* После выхода аккаунт создаётся заново из чистого гостя — не тащим старый снимок. */
        const merged = body.merge === false ? null : mergeGuestState(st, [await guestState(req)]);
        const finalState = merged || st;
        await saveState(a.id, finalState);
        await syncPlayer(a, finalState);
        await notify(a.id, 'system', 'Добро пожаловать в Муся-кликер!', 'Аккаунт создан. Гостевой прогресс перенесён, данные синхронизируются между устройствами.');
        const token = await sign({ sub: a.id, pv: num(a.pw_ver), exp: Date.now() + 30 * 86400000 });
        return json({ ok: true, account: publicAccount(a), state: finalState, token }, 200, { ...h, 'Set-Cookie': accountCookie(req, token) });
      }
      if (!existing) return json({ error: 'Неверный логин или пароль' }, 401, h);
      const a = await dbOne(`/rest/v1/accounts?id=eq.${encVal(existing.id)}&select=*`);
      const hash = await sha256(`${login}:${a.salt}:${pass}`);
      if (hash !== a.pass_hash || a.banned) return json({ error: 'Неверный логин или пароль' }, 401, h);
      /* Обычный гость при входе объединяет прогресс с аккаунтом. Чистый гость
         после выхода — нет: серверный снимок возвращается без изменений. */
      const cleanLogin = body.merge === false;
      const incoming = cleanLogin ? [] : [cleanState(body.state), await guestState(req)];
      let { data, updated_at } = await loadState(a.id);
      if (cleanLogin) {
        if (!data || !Object.keys(data).length) { data = {}; updated_at = await saveState(a.id, data) }
      } else if (!data || !Object.keys(data).length) {
        data = cleanState(body.state);
        const merged = mergeGuestState(data, afterReset(data, incoming));
        if (merged) data = merged;
        await saveState(a.id, data);
      } else {
        const merged = mergeGuestState(data, afterReset(data, incoming));
        if (merged) { data = merged; updated_at = await saveState(a.id, data) }
      }
      await dbFetch(`/rest/v1/accounts?id=eq.${encVal(a.id)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' },
        body: JSON.stringify({ last_login: new Date().toISOString() })
      });
      await syncPlayer(a, data);
      const token = await sign({ sub: a.id, pv: num(a.pw_ver), exp: Date.now() + 30 * 86400000 });
      return json({ ok: true, account: publicAccount(a), state: data, updated_at, token }, 200, { ...h, 'Set-Cookie': accountCookie(req, token) });
    }

    if (action === 'logout' || action === 'guest_clear') {
      /* Удаляем гостевой снимок по cookie игрока — после выхода он больше не должен
         прилипать к аккаунту. Account_state не трогаем: прогресс аккаунта живёт в базе. */
      const pid = await playerId(req);
      if (pid) await deleteRows(`/rest/v1/guest_state?player_id=eq.${encVal(pid)}`);
      const hd = new Headers(h);
      hd.set('Content-Type', 'application/json');
      hd.append('Set-Cookie', accountCookie(req, ''));
      hd.append('Set-Cookie', `musya_pid=; HttpOnly; SameSite=${sameSite(req)}; Path=/; Max-Age=0;${secureCookie(req)}`);
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: hd });
    }

    if (action === 'market_get') {
      const m = await tickMarket(await marketRow(), true);
      return json(marketView(m), 200, h);
    }

    if (action === 'market_trade') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405, h);
      const id = String(body.id || '').slice(0, 64), side = String(body.side || '');
      const amount = num(body.amount);
      if (!id || (side !== 'buy' && side !== 'sell')) return json({ error: 'bad trade' }, 400, h);
      if (!(amount > 0) || amount > 1e12) return json({ error: 'bad amount' }, 400, h);
      const sess = await accountSession(req);
      const pid = await playerId(req);
      let m = await marketRow();
      decayMarket(m);
      const rows = await dbJson('/rest/v1/market_trades?on_conflict=id', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Prefer': 'resolution=ignore-duplicates,return=representation' },
        body: JSON.stringify([{ id, side, amount, price: m.price, player_id: pid, account_id: sess?.sub || null }])
      });
      if (Array.isArray(rows) && rows.length) {
        /* Влияние зависит только от размера и стороны сделки: покупка поднимает
           курс, продажа снижает. Раньше объём предыдущей покупки почти полностью
           гасил последующие продажи, и курс залипал на высоком значении. */
        const impact = Math.min(.2, Math.log10(1 + amount) / 30);
        m.price = clampPrice(side === 'buy' ? m.price * (1 + impact) : m.price / (1 + impact));
        if (side === 'buy') m.buy_volume = num(m.buy_volume) + amount;
        else m.sell_volume = num(m.sell_volume) + amount;
        m.history.push([Date.now(), Math.round(m.price * 100000) / 100000]);
        m.history = m.history.slice(-180);
        /* Одна запись за сделку: опросы market_get больше не перезаписывают курс. */
        await saveMarket(m);
      }
      return json(marketView(m), 200, h);
    }

    if (action === 'anticlick') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405, h);
      const cps = Math.max(0, Math.min(1000, num(body.cps)));
      const until = new Date(Math.max(Date.now(), Math.min(Date.now() + 600000, num(body.until)))).toISOString();
      const sess = await accountSession(req), pid = await playerId(req);
      const a = sess?.sub ? await dbOne(`/rest/v1/accounts?id=eq.${encVal(String(sess.sub))}&select=id,login,anticlick_banned_until`) : null;
      const write = (path: string, body: any) => dbFetch(path, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }, body: JSON.stringify(body)
      });
      if (a) await write(`/rest/v1/accounts?id=eq.${encVal(a.id)}`, { anticlick_banned_until: until });
      else if (pid) await write(`/rest/v1/players?id=eq.${encVal(pid)}`, { anticlick_banned_until: until });
      await dbFetch('/rest/v1/anticlick_logs', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' },
        body: JSON.stringify({ account_id: a?.id || null, player_id: pid, login: a?.login || '', cps })
      });
      return json({ ok: true, until }, 200, h);
    }

    /* Публичная таблица лидеров: метрики берём из полных снимков, а не из
       денормализованной таблицы players. Ники отдаём сразу в цензурированном виде. */
    if (action === 'leaderboard') {
      const accs = await dbJson('/rest/v1/accounts?select=id,login,nick,role,banned,last_seen,last_login&banned=eq.false&limit=1000');
      const pl = await dbJson('/rest/v1/players?select=id,account_id,nick,fish,mycr,level,last_visit,banned&banned=eq.false&limit=1000');
      const states = await dbJson('/rest/v1/account_state?select=account_id,data&limit=1000');
      const guests = await dbJson('/rest/v1/guest_state?select=player_id,data&limit=1000');
      const aState = new Map((states || []).map((s: any) => [s.account_id, s.data || {}]));
      const gState = new Map((guests || []).map((s: any) => [s.player_id, s.data || {}]));
      const withAccount = new Set((pl || []).map((p: any) => p.account_id).filter(Boolean));
      const metrics = (st: any, fallback: any) => {
        const m = st?.[K_MAIN] || {}, c = st?.[K_CASES] || {}, ach = st?.['musya-ach-v1'] || {};
        const mine = st?.[K_MINE] || {}, burn = st?.[K_BURN] || {};
        return {
          fish: Math.max(0, num(m.c ?? fallback?.fish)),
          mycr: Math.max(0, num(m.mysr ?? fallback?.mycr)),
          level: Math.max(1, gameLevel(m.t ?? 0), num(fallback?.level)),
          earned: Math.max(0, num(m.t)),
          play: Math.max(0, num(ach?.st?.play)),
          clicks: Math.max(0, num(ach?.st?.clicks)),
          cases: Array.isArray(c.hist) ? c.hist.length : 0,
          skins: Array.isArray(m.s) ? m.s.length : 0,
          mining: Math.max(0, num(mine.total)),
          burn: Math.max(0, num(burn.total))
        };
      };
      const rows: any[] = [];
      for (const a of (accs || [])) {
        rows.push({
          id: a.id, nick: censorNick(a.nick || a.login), login: a.login,
          role: a.role || 'player', online: Date.now() - Date.parse(a.last_seen || a.last_login || 0) < 120000,
          metrics: metrics(aState.get(a.id), null)
        });
      }
      for (const p of (pl || [])) {
        if (p.account_id && withAccount.has(p.account_id)) continue;
        rows.push({
          id: p.id, nick: censorNick(p.nick || 'Гость'), login: '', role: 'player',
          online: Date.now() - Date.parse(p.last_visit || 0) < 120000,
          metrics: metrics(gState.get(p.id), p)
        });
      }
      return json({ ok: true, rows, updatedAt: new Date().toISOString() }, 200, h);
    }

    const a = await getAccount(req);
    if (!a) return json({ error: 'Нужно войти в аккаунт' }, 401, h);

    if (action === 'save') {
      /* Не даём старому локальному кэшу затереть новые серверные данные. */
      const cur = await loadState(a.id);
      if (body.base && cur.updated_at && Date.parse(cur.updated_at) > Date.parse(body.base) + 1000) {
        return json({ ok: false, conflict: true, state: cur.data, updated_at: cur.updated_at }, 200, h);
      }
      const st = cleanState(body.state);
      const refPaid = await activateReferrals(a.id, st);
      const updated_at = await saveState(a.id, st);
      await syncPlayer(a, st);
      return json({ ok: true, updated_at, ...(refPaid ? { state: st } : {}) }, 200, h);
    }

    if (action === 'reset') {
      /* Обнуление прогресса игроком: $MYCR и счётчик бонусов сохраняются.
         Клиент присылает уже очищенный снимок, сервер гарантирует поля бонуса. */
      const st = cleanState(body.state);
      const main = st[K_MAIN] && typeof st[K_MAIN] === 'object' ? st[K_MAIN] : (st[K_MAIN] = {});
      main.mysr = Math.max(0, Math.round(num(main.mysr) * 100) / 100);
      main.rc = Math.min(RESET_CAP, Math.max(0, Math.floor(num(main.rc))));
      main.resetAt = Date.now();
      /* Сразу убираем гостевой снимок: иначе «Загрузить с сервера» снова
         притянул бы старый прогресс через объединение с гостем. */
      const pid = await playerId(req);
      if (pid) await deleteRows(`/rest/v1/guest_state?player_id=eq.${encVal(pid)}`);
      const updated_at = await saveState(a.id, st);
      await syncPlayer(a, st);
      await notify(a.id, 'system', 'Прогресс обнулен', `Обнулений: ${main.rc} · постоянный бонус к покупке $MYCR: +${main.rc * 5}%`);
      return json({ ok: true, state: st, updated_at }, 200, h);
    }

    if (action === 'load') {
      const r = await loadState(a.id);
      const merged = mergeGuestState(r.data, afterReset(r.data, [await guestState(req)]));
      if (merged) { r.data = merged; r.updated_at = await saveState(a.id, merged) }
      return json({ ok: true, state: r.data, updated_at: r.updated_at, account: publicAccount(a) }, 200, h);
    }

    if (action === 'notifications') {
      const list = await dbJson(`/rest/v1/notifications?account_id=eq.${encVal(a.id)}&select=*&order=created_at.desc&limit=100`);
      const unread = await dbOne(`/rest/v1/notifications?account_id=eq.${encVal(a.id)}&is_read=eq.false&select=id&limit=1`);
      const r = await dbFetch(`/rest/v1/notifications?account_id=eq.${encVal(a.id)}&is_read=eq.false&select=id`, { headers: { 'Prefer': 'count=exact', 'Range': '0-0' } });
      const total = Number(r.headers.get('content-range')?.split('/')[1] || (unread ? 1 : 0));
      return json({ ok: true, list, unread: total }, 200, h);
    }

    if (action === 'notif_read') {
      if (body.all) await dbFetch(`/rest/v1/notifications?account_id=eq.${encVal(a.id)}&is_read=eq.false`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }, body: JSON.stringify({ is_read: true }) });
      else if (body.id) await dbFetch(`/rest/v1/notifications?id=eq.${encVal(String(body.id))}&account_id=eq.${encVal(a.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }, body: JSON.stringify({ is_read: true }) });
      return json({ ok: true }, 200, h);
    }

    if (action === 'notif_delete') {
      if (body.all) await dbFetch(`/rest/v1/notifications?account_id=eq.${encVal(a.id)}`, { method: 'DELETE', headers: { 'Prefer': 'return=minimal' } });
      else if (body.id) await dbFetch(`/rest/v1/notifications?id=eq.${encVal(String(body.id))}&account_id=eq.${encVal(a.id)}`, { method: 'DELETE', headers: { 'Prefer': 'return=minimal' } });
      return json({ ok: true }, 200, h);
    }

    if (action === 'gift_send') {
      const { data: st } = await loadState(a.id);
      const skins = Array.isArray(st?.[K_MAIN]?.s) ? st[K_MAIN].s.length : 0;
      if (skins < TOTAL_SKINS) return json({ error: `Подарки откроются после сбора всех ${TOTAL_SKINS} образов (сейчас ${skins})` }, 403, h);
      const to = String(body.to || '').trim();
      let target = await dbOne(`/rest/v1/accounts?login=eq.${encVal(to)}&select=*`);
      if (!target) target = await dbOne(`/rest/v1/accounts?nick=eq.${encVal(to)}&select=*`);
      if (!target && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(to)) target = await dbOne(`/rest/v1/accounts?id=eq.${encVal(to)}&select=*`);
      if (!target || target.id === a.id) return json({ error: 'Игрок не найден' }, 404, h);
      if (target.banned) return json({ error: 'Этот аккаунт заблокирован' }, 403, h);
      const reward = body.reward;
      if (!reward || !['fish', 'mycr', 'case', 'item', 'shard', 'soul'].includes(reward.kind)) return json({ error: 'Неверный подарок' }, 400, h);
      const amount = Math.floor(num(reward.amount));
      if (amount < 1 || amount > MAX_REWARD) return json({ error: 'Неверное количество' }, 400, h);
      if (reward.kind === 'fish' && num(st[K_MAIN].c) < amount) return json({ error: 'Не хватает рыбок' }, 400, h);
      if (reward.kind === 'mycr' && num(st[K_MAIN].mysr) < amount) return json({ error: 'Не хватает $MYCR' }, 400, h);
      if (reward.kind === 'shard' && num(st[K_CASES].shards) < amount) return json({ error: 'Не хватает осколков' }, 400, h);
      if (reward.kind === 'soul' && num(st[K_MAIN].souls) < amount) return json({ error: 'Не хватает душ' }, 400, h);
      /* Списываем у отправителя */
      if (reward.kind === 'fish') st[K_MAIN].c = num(st[K_MAIN].c) - amount;
      if (reward.kind === 'mycr') st[K_MAIN].mysr = Math.round((num(st[K_MAIN].mysr) - amount) * 100) / 100;
      if (reward.kind === 'shard') st[K_CASES].shards = num(st[K_CASES].shards) - amount;
      if (reward.kind === 'soul') st[K_MAIN].souls = num(st[K_MAIN].souls) - amount;
      await saveState(a.id, st);
      const rows = await dbJson('/rest/v1/gifts', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=representation' },
        body: JSON.stringify({ sender_id: a.id, receiver_id: target.id, reward, message: String(body.message || '').slice(0, 160) })
      });
      const gift = Array.isArray(rows) ? rows[0] : rows;
      await notify(target.id, 'gift', 'Вам подарок от ' + censorNick(a.nick || a.login), String(body.message || 'Загляните в подарки'), { giftId: gift.id, reward, from: censorNick(a.nick || a.login) });
      await notify(a.id, 'gift', 'Подарок отправлен', `Подарок для ${censorNick(target.nick || target.login)} ждёт получателя`);
      return json({ ok: true }, 200, h);
    }

    if (action === 'gifts') {
      const inc = await dbJson(`/rest/v1/gifts?receiver_id=eq.${encVal(a.id)}&select=*,sender:accounts!gifts_sender_id_fkey(login,nick)&order=created_at.desc&limit=100`);
      const out = await dbJson(`/rest/v1/gifts?sender_id=eq.${encVal(a.id)}&select=*,receiver:accounts!gifts_receiver_id_fkey(login,nick)&order=created_at.desc&limit=100`);
      const pl = await dbOne(`/rest/v1/players?account_id=eq.${encVal(a.id)}&select=level&limit=1`);
      const st = (await loadState(a.id)).data || {};
      const level = levelOf(st, pl?.level);
      const clean = (g: any) => ({
        ...g,
        sender_name: censorNick(g.sender_name || ''),
        sender: g.sender ? { ...g.sender, nick: censorNick(g.sender.nick || g.sender.login) } : null,
        receiver: g.receiver ? { ...g.receiver, nick: censorNick(g.receiver.nick || g.receiver.login) } : null
      });
      return json({ ok: true, incoming: (inc || []).map(clean), outgoing: (out || []).map(clean), level, canAccept: level >= GIFT_LEVEL }, 200, h);
    }

    if (action === 'gift_accept' || action === 'gift_decline') {
      const id = String(body.id || '');
      const gift = await dbOne(`/rest/v1/gifts?id=eq.${encVal(id)}&select=*`);
      if (!gift || gift.receiver_id !== a.id || gift.status !== 'pending') return json({ error: 'Подарок недоступен' }, 404, h);

      if (action === 'gift_decline') {
        /* Статус меняется только у строки со статусом pending — второй запрос не пройдёт. */
        const claim = await claimRow(`/rest/v1/gifts?id=eq.${encVal(id)}&status=eq.pending`, { status: 'declined' });
        if (!claim.length) return json({ error: 'Подарок уже обработан' }, 409, h);
        await dbFetch(`/rest/v1/notifications?account_id=eq.${encVal(a.id)}&data->>giftId=eq.${encVal(id)}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }, body: JSON.stringify({ is_read: true })
        });
        if (gift.sender_id) await notify(gift.sender_id, 'gift', 'Подарок отклонён', `${censorNick(a.nick || a.login)} не принял подарок`);
        return json({ ok: true }, 200, h);
      }

      const { data: st } = await loadState(a.id);
      const pl = await dbOne(`/rest/v1/players?account_id=eq.${encVal(a.id)}&select=level&limit=1`);
      const level = levelOf(st, pl?.level);
      /* Не подходит по условиям — подарок остаётся ждать, а не помечается принятым. */
      if (level < GIFT_LEVEL) return json({ error: `Принять подарок можно с ${GIFT_LEVEL} уровня Муси (у вас ${level})`, need: GIFT_LEVEL }, 403, h);

      const claim = await claimRow(`/rest/v1/gifts?id=eq.${encVal(id)}&status=eq.pending`, { status: 'accepted', accepted_at: new Date().toISOString() });
      if (!claim.length) return json({ error: 'Подарок уже принят' }, 409, h);
      try {
        applyGameReward(st, gift.reward);
        const updated_at = await saveState(a.id, st);
        await syncPlayer(a, st);
        /* Связанное уведомление больше не должно всплывать и повторно начислять награду. */
        await dbFetch(`/rest/v1/notifications?account_id=eq.${encVal(a.id)}&data->>giftId=eq.${encVal(id)}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }, body: JSON.stringify({ is_read: true })
        });
        if (gift.sender_id) await notify(gift.sender_id, 'gift', 'Подарок принят', `${censorNick(a.nick || a.login)} принял ваш подарок`);
        return json({ ok: true, state: st, updated_at, gift: claim[0] }, 200, h);
      } catch (e) {
        /* Начисление не удалось — возвращаем подарок в ожидание, чтобы он не пропал. */
        await dbFetch(`/rest/v1/gifts?id=eq.${encVal(id)}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }, body: JSON.stringify({ status: 'pending', accepted_at: null })
        });
        throw e;
      }
    }

    if (action === 'promo_activate') {
      const code = normalizePromoCode(body.code);
      const p = code ? await dbOne(`/rest/v1/promo_codes?code=eq.${encVal(code)}&select=*`) : null;
      if (!p) return json({ error: 'Промокод не найден' }, 404, h);
      if (!p.enabled) return json({ error: 'Промокод отключён' }, 404, h);
      if (p.expires_at && new Date(p.expires_at).getTime() < Date.now()) return json({ error: 'Срок действия промокода истёк' }, 410, h);
      if (num(p.uses) >= num(p.max_uses)) return json({ error: 'Лимит использований исчерпан' }, 410, h);
      if (p.target_account && p.target_account !== a.id) return json({ error: 'Промокод доступен другому аккаунту' }, 403, h);
      const used = await dbOne(`/rest/v1/promo_uses?code_id=eq.${encVal(p.id)}&account_id=eq.${encVal(a.id)}&select=code_id`);
      if (used) return json({ error: 'Вы уже использовали этот промокод' }, 409, h);
      const { data: st } = await loadState(a.id);
      applyGameReward(st, p.reward);
      await saveState(a.id, st);
      await dbFetch('/rest/v1/promo_uses', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }, body: JSON.stringify({ code_id: p.id, account_id: a.id }) });
      await dbFetch(`/rest/v1/promo_codes?id=eq.${encVal(p.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }, body: JSON.stringify({ uses: num(p.uses) + 1 }) });
      await notify(a.id, 'promo', 'Промокод активирован', code);
      return json({ ok: true, state: st, reward: p.reward }, 200, h);
    }

    if (action === 'promos') {
      const list = await dbJson(`/rest/v1/promo_uses?account_id=eq.${encVal(a.id)}&select=code_id,used_at,codes:promo_codes(code,reward)`);
      return json({ ok: true, list }, 200, h);
    }

    /* ===== Рефералы ===== */
    if (action === 'ref_info') {
      return json(await refInfoFor(a.id), 200, h);
    }

    if (action === 'ref_bind') {
      const code = String(body.code || '').trim();
      if (!/^[0-9a-f-]{8,40}$/i.test(code)) return json({ error: 'Неверная реферальная ссылка' }, 400, h);
      const inviter = await dbOne(`/rest/v1/accounts?id=eq.${encVal(code)}&select=id,login,nick,banned`);
      if (!inviter || inviter.banned) return json({ error: 'Пригласивший не найден' }, 404, h);
      if (inviter.id === a.id) return json({ error: 'Нельзя привязаться к самому себе' }, 400, h);
      const active = await refActiveRow(a.id);
      if (active) return json({ error: 'Вы уже привязаны к рефералу' }, 409, h);
      const old = await dbOne(`/rest/v1/referrals?inviter_id=eq.${encVal(inviter.id)}&invitee_account_id=eq.${encVal(a.id)}&select=id,active`);
      if (old) return json({ error: 'Вы уже отвязались от этого реферала' }, 409, h);
      const created = await dbJson('/rest/v1/referrals', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=representation' },
        body: JSON.stringify({ code: crypto.randomUUID(), inviter_id: inviter.id, invitee_account_id: a.id, active: true, activated: false, bonus_paid: false, bonus_total: 0 })
      });
      if (!Array.isArray(created) || !created.length) return json({ error: 'Не удалось привязаться — попробуйте ещё раз' }, 500, h);
      await notify(a.id, 'referral', 'Привязка к рефералу', 'Вы привязаны к пригласившему ' + censorNick(inviter.nick || inviter.login) + '. Бонусы начислятся после первых 10 кликов.', { kind: 'referral' });
      await notify(inviter.id, 'referral', 'Новый реферал', censorNick(a.nick || a.login) + ' перешёл по вашей ссылке', { kind: 'referral' });
      await logAdmin('ref_bind', inviter.login, { accountId: inviter.id, invitee: a.id });
      await logAdmin('ref_bind', a.login, { accountId: a.id, inviter: inviter.id });
      return json({ ok: true, info: await refInfoFor(a.id) }, 200, h);
    }

    if (action === 'ref_unbind') {
      const row = await refActiveRow(a.id);
      if (!row) return json({ error: 'Активной реферальной связи нет' }, 404, h);
      await dbFetch(`/rest/v1/referrals?id=eq.${encVal(row.id)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' },
        body: JSON.stringify({ active: false, closed_at: new Date().toISOString() })
      });
      const inviter = await dbOne(`/rest/v1/accounts?id=eq.${encVal(row.inviter_id)}&select=id,login,nick`);
      if (inviter) await notify(inviter.id, 'referral', 'Реферал отвязался', censorNick(a.nick || a.login) + ' отвязался от вашей реферальной ссылки. Бонусы больше не начисляются.', { kind: 'referral' });
      await notify(a.id, 'referral', 'Отвязка от реферала', 'Вы больше не связаны с пригласившим. Повторно привязаться к нему нельзя, но можно к другому игроку.', { kind: 'referral' });
      await logAdmin('ref_unbind', a.login, { accountId: a.id, inviter: row.inviter_id });
      if (inviter) await logAdmin('ref_unbind', inviter.login, { accountId: inviter.id, invitee: a.id });
      return json({ ok: true }, 200, h);
    }

    if (action === 'ref_remove') {
      const id = String(body.id || '');
      const row = await dbOne(`/rest/v1/referrals?id=eq.${encVal(id)}&inviter_id=eq.${encVal(a.id)}&select=*`);
      if (!row) return json({ error: 'Реферал не найден' }, 404, h);
      await dbFetch(`/rest/v1/referrals?id=eq.${encVal(id)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' },
        body: JSON.stringify({ active: false, closed_at: new Date().toISOString() })
      });
      if (row.invitee_account_id) await notify(row.invitee_account_id, 'referral', 'Реферальная связь удалена', 'Пригласивший удалил вас из списка рефералов. Вы можете продолжить играть как обычно.', { kind: 'referral' });
      await logAdmin('ref_remove', a.login, { accountId: a.id, invitee: row.invitee_account_id });
      return json({ ok: true }, 200, h);
    }

    return json({ error: 'unknown action' }, 404, h);
  } catch (e) {
    return json({ error: String(e?.message || e) }, 500, h);
  }
});
