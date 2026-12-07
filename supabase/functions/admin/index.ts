import { cors, cookie, dbHeaders, dbUrl, eqConst, json, sameSite, secureCookie, sha256, sign, verify } from '../_shared.ts';

const NAME = 'musya_admin';
const SALT = 'musya-admin-salt';
const AGE = 60 * 60 * 12;

function sessionCookie(req: Request, value: string): string {
  return `${NAME}=${value}; HttpOnly; SameSite=${sameSite(req)}; Path=/; Max-Age=${value ? AGE : 0};${secureCookie(req)}`;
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
    if (body.login !== 'admin' || !expected || !eqConst(got, expected)) return json({ error: 'bad credentials' }, 401, h);
    const token = await sign({ sub: 'admin', exp: Date.now() + AGE * 1000 });
    return json({ ok: true }, 200, { ...h, 'Set-Cookie': sessionCookie(req, token) });
  }
  if (action === 'logout') return json({ ok: true }, 200, { ...h, 'Set-Cookie': sessionCookie(req, '') });

  if (!admin || admin.sub !== 'admin') return json({ error: 'unauthorized' }, 401, h);
  const url = dbUrl();
  if (!url) return json({ error: 'db not configured' }, 503, h);

  if (action === 'list') {
    const r = await fetch(url + '/rest/v1/players?select=*&order=last_visit.desc&limit=500', { headers: dbHeaders() });
    if (!r.ok) return json({ error: await r.text() }, 502, h);
    return new Response(await r.text(), { status: 200, headers: h });
  }

  if (action === 'ban' || action === 'delete') {
    let body: any = {}; try { body = await req.json(); } catch (_) {}
    const id = String(body.id || '').replace(/[^a-zA-Z0-9-]/g, '');
    if (!id) return json({ error: 'bad id' }, 400, h);
    const r = action === 'ban'
      ? await fetch(url + '/rest/v1/players?id=eq.' + id, { method: 'PATCH', headers: dbHeaders(), body: JSON.stringify({ banned: !!body.banned }) })
      : await fetch(url + '/rest/v1/players?id=eq.' + id, { method: 'DELETE', headers: dbHeaders() });
    if (!r.ok) return json({ error: await r.text() }, 502, h);
    return json({ ok: true }, 200, h);
  }
  return json({ error: 'unknown action' }, 404, h);
});
