// Общие помощники для Supabase Edge Functions (Deno)
const enc = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function eqConst(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function hmac(data: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

export async function sha256(data: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(data)));
}

function b64url(obj: unknown): string {
  const bytes = enc.encode(JSON.stringify(obj));
  let bin = '';
  bytes.forEach(b => bin += String.fromCharCode(b));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(s: string): any {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/');
  return JSON.parse(atob(pad + '='.repeat((4 - pad.length % 4) % 4)));
}

export function secret(): string {
  return Deno.env.get('SESSION_SECRET') || 'dev-only-change-me';
}

export async function sign(payload: unknown): Promise<string> {
  const p = b64url(payload);
  return p + '.' + await hmac(p, secret());
}

export async function verify(token: string | null): Promise<any> {
  if (!token) return null;
  const [p, sig] = token.split('.');
  if (!p || !sig) return null;
  if (!eqConst(sig, await hmac(p, secret()))) return null;
  try {
    const data = unb64url(p);
    return data.exp && data.exp >= Date.now() ? data : null;
  } catch (_) {
    return null;
  }
}

/* Cookie могут быть дублированы, обрезаны или содержать битую percent-кодировку.
   Перебираем все значения и никогда не падаем из-за одного повреждённого файла. */
export function cookies(req: Request, name: string): string[] {
  const raw = req.headers.get('cookie') || '';
  const out: string[] = [];
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0 || part.slice(0, i).trim() !== name) continue;
    const v = part.slice(i + 1).trim();
    try { out.push(decodeURIComponent(v)); } catch (_) { out.push(v); }
  }
  return out;
}
export function cookie(req: Request, name: string): string | null {
  const list = cookies(req, name);
  return list.length ? list[list.length - 1] : null;
}
/* Берём первый валидный токен: просроченный/старый файл не должен забивать
   свежий токен из заголовка или другую копию cookie. */
export async function verifyAny(values: (string | null | undefined)[]): Promise<any> {
  for (const v of values) {
    const s = await verify(v || null);
    if (s) return s;
  }
  return null;
}

export function cors(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') || '*';
  return {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Musya-Session'
  };
}

export function sameSite(req: Request): string {
  const origin = req.headers.get('origin') || '';
  const host = (req.headers.get('host') || '').split(':')[0];
  if (origin && host) {
    try { return new URL(origin).hostname === host ? 'Lax' : 'None'; } catch (_) {}
  }
  /* Без Origin Lax выставил бы cookie, которую междоменный API потом не получит.
     Тогда сессия каждые несколько заходов «теряется». */
  return secureCookie(req) ? 'None' : 'Lax';
}

export function secureCookie(req: Request): string {
  const proto = req.headers.get('x-forwarded-proto') || new URL(req.url).protocol.replace(':', '');
  return proto === 'https' ? ' Secure;' : '';
}

export function dbHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'apikey': Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
    'Authorization': `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''}`
  };
}

export function dbUrl(): string | null {
  return Deno.env.get('SUPABASE_URL') || null;
}

export function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...extraHeaders, 'Content-Type': 'application/json' }
  });
}

/* ===== Общие helpers для аккаунтов и админки ===== */
export const ACC_COOKIE = 'musya_account';

/* Промокоды: русские и латинские буквы, цифры, дефис и подчёркивание.
   Регистр не важен (и для кириллицы), но «А» и «A» — разные буквы. */
export function normalizePromoCode(raw: any): string {
  return String(raw == null ? '' : raw).trim().toUpperCase().slice(0, 24);
}
export function validPromoCode(code: string): boolean {
  return /^[A-ZА-ЯЁ0-9_-]{3,24}$/.test(code);
}

export function accountCookie(req: Request, value: string): string {
  return `${ACC_COOKIE}=${value}; HttpOnly; SameSite=${sameSite(req)}; Path=/; Max-Age=${value ? 60 * 60 * 24 * 30 : 0};${secureCookie(req)}`;
}

export async function accountSession(req: Request): Promise<any> {
  /* Браузеры всё чаще блокируют сторонние cookie (GitHub Pages -> Supabase),
     поэтому токен дополнительно принимаем из заголовка. Заголовок проверяем
     первым: свежая сессия важнее любой старой cookie. */
  const s = await verifyAny([req.headers.get('x-musya-session'), ...cookies(req, ACC_COOKIE)]);
  return s && s.sub ? s : null;
}

export function dbFetch(path: string, opts: RequestInit = {}): Promise<Response> {
  const url = dbUrl();
  if (!url) throw new Error('db not configured');
  const headers: Record<string, string> = { ...dbHeaders(), ...(opts.headers as Record<string, string> || {}) };
  return fetch(url + path, { ...opts, headers });
}

export async function dbJson(path: string, opts: RequestInit = {}): Promise<any> {
  const r = await dbFetch(path, opts);
  const t = await r.text();
  if (!r.ok) throw new Error(t || ('db error ' + r.status));
  return t ? JSON.parse(t) : null;
}

export async function dbOne(path: string): Promise<any> {
  const a = await dbJson(path);
  return Array.isArray(a) ? (a[0] || null) : a;
}

export function encVal(v: string | number | boolean | null): string {
  if (v === null || v === undefined) return 'null';
  return encodeURIComponent(typeof v === 'string' ? v : String(v));
}

/* Начисление наград прямо в сохранении игрока (используется админкой и подарками). */
export function applyGameReward(st: any, r: any): any {
  if (!st || typeof st !== 'object') st = {};
  const K_MAIN = 'musya-clicker', K_CASES = 'musya-cases-v1';
  st[K_MAIN] = st[K_MAIN] && typeof st[K_MAIN] === 'object' ? st[K_MAIN] : {};
  st[K_CASES] = st[K_CASES] && typeof st[K_CASES] === 'object' ? st[K_CASES] : {};
  const main = st[K_MAIN], cases = st[K_CASES];
  const pigState = (): any => {
    if (!st['musya-piggy-v1'] || typeof st['musya-piggy-v1'] !== 'object' || Array.isArray(st['musya-piggy-v1'])) st['musya-piggy-v1'] = {};
    return st['musya-piggy-v1'];
  };
  const n = Number(r?.amount); const amount = Math.max(1, Math.floor(isFinite(n) ? n : 0));
  switch (r?.kind) {
    case 'fish': main.c = (Number(main.c) || 0) + amount; main.t = (Number(main.t) || 0) + amount; break;
    case 'mycr': main.mysr = Math.round(((Number(main.mysr) || 0) + amount) * 100) / 100; break;
    case 'shard': cases.shards = (Number(cases.shards) || 0) + amount; break;
    case 'soul': main.souls = (Number(main.souls) || 0) + amount; break;
    case 'nft': {
      const i = Math.max(0, Math.min(14, Math.floor(Number(r.item) || 0)));
      const list = Array.isArray(main.nft) ? main.nft : [];
      if (!list.includes(i)) list.push(i);
      main.nft = list;
      if (!cases.lv || typeof cases.lv !== 'object') cases.lv = {};
      if (!cases.lv['n' + i]) cases.lv['n' + i] = 1;
      break;
    }
    case 'skin':
    case 'item': {
      const i = Math.max(0, Math.min(26, Math.floor(Number(r.item) || 0)));
      const list = Array.isArray(main.s) ? main.s : [];
      if (!list.includes(i)) list.push(i);
      main.s = list;
      if (!cases.lv || typeof cases.lv !== 'object') cases.lv = {};
      if (!cases.lv[i]) cases.lv[i] = 1;
      break;
    }
    case 'pigskin':
    case 'pigequip': {
      /* Образы только для раздела «Свинка-копилка»: в основной коллекции не появляются. */
      const i = Math.max(0, Math.min(11, Math.floor(Number(r.item) || 0)));
      const pig = pigState();
      const list = Array.isArray(pig.skins) ? pig.skins : [];
      if (!list.includes(i)) list.push(i);
      pig.skins = list;
      if (r.kind === 'pigequip') pig.skin = i;
      break;
    }
    case 'pigcoin': {
      /* Монеты свинки идут в общий баланс $MYCR и в её счётчик накоплений. */
      const val = Math.max(0, Math.round((Number(r?.amount) || 0) * 100) / 100);
      main.mysr = Math.round(((Number(main.mysr) || 0) + val) * 100) / 100;
      const pig = pigState();
      pig.earned = Math.round(((Number(pig.earned) || 0) + val) * 100) / 100;
      break;
    }
    case 'pigcase': {
      const pig = pigState();
      if (!pig.cases || typeof pig.cases !== 'object' || Array.isArray(pig.cases)) pig.cases = {};
      const gifts = Array.isArray(pig.cases.gifts) ? pig.cases.gifts : [];
      gifts.push({ i: Math.max(0, Math.min(2, Math.floor(Number(r.item) || 0))), n: amount, from: String(r.from || 'Администратор').slice(0, 40) });
      pig.cases.gifts = gifts;
      break;
    }
    case 'achievement': {
      const a = st['musya-ach-v1'] && typeof st['musya-ach-v1'] === 'object' ? st['musya-ach-v1'] : (st['musya-ach-v1'] = {});
      a.got = a.got && typeof a.got === 'object' ? a.got : {};
      a.got[String(r.achievement || r.item || 'admin')] = 1;
      break;
    }
    case 'boost': {
      const id = String(r.boost || r.item || '').slice(0, 8);
      const list = Array.isArray(main.m) ? main.m : [];
      if (id && !list.includes(id)) list.push(id);
      main.m = list;
      break;
    }
    case 'case': {
      const gifts = Array.isArray(cases.gifts) ? cases.gifts : [];
      gifts.push({ c: Math.max(0, Math.min(9, Math.floor(Number(r.caseIndex) || 0))), k: r.caseKind === 'crypto' ? 'crypto' : 'fish', n: amount, from: String(r.from || 'Администратор').slice(0, 40) });
      cases.gifts = gifts;
      break;
    }
  }
  return st;
}

export async function logAdmin(action: string, target = '', details: unknown = {}): Promise<void> {
  try {
    await dbFetch('/rest/v1/admin_logs', {
      method: 'POST',
      headers: { 'Prefer': 'return=minimal', 'Content-Type': 'application/json' },
      body: JSON.stringify({ admin: 'admin', action, target, details })
    });
  } catch (_) {}
}
