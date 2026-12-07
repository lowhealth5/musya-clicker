// Общие помощники для Supabase Edge Functions (Deno, без внешних библиотек)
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

export async function verify(token: string | null): Promise<any | null> {
  if (!token) return null;
  const [p, sig] = token.split('.');
  if (!p || !sig) return null;
  if (!eqConst(sig, await hmac(p, secret()))) return null;
  try {
    const data = unb64url(p);
    return data.exp && data.exp >= Date.now() ? data : null;
  } catch (_) { return null; }
}

export function cookie(req: Request, name: string): string | null {
  const raw = req.headers.get('cookie') || '';
  const found = raw.split(';').map(x => x.trim()).find(x => x.startsWith(name + '='));
  return found ? decodeURIComponent(found.slice(name.length + 1)) : null;
}

export function cors(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') || '*';
  return {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  };
}

export function sameSite(req: Request): string {
  const origin = req.headers.get('origin') || '';
  const host = (req.headers.get('host') || '').split(':')[0];
  if (!origin || !host) return 'Lax';
  try { return new URL(origin).hostname === host ? 'Lax' : 'None'; } catch (_) { return 'Lax'; }
}

export function secureCookie(req: Request): string {
  const proto = req.headers.get('x-forwarded-proto') || new URL(req.url).protocol.replace(':', '');
  return proto === 'https' ? ' Secure;' : '';
}

export function dbHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'apikey': Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
    'Authorization': 'Bearer ' + (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '')
  };
}

export function dbUrl(): string {
  return (Deno.env.get('SUPABASE_URL') || '').replace(/\/$/, '');
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
}
