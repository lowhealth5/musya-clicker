import { cookies, cors, dbFetch, dbHeaders, dbUrl, json, verifyAny } from '../_shared.ts';

const NAME = 'musya_pid';

Deno.serve(async (req: Request) => {
  const h = cors(req);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });

  const id = (await verifyAny(cookies(req, NAME)))?.id;
  if (!id) return json({ error: 'no player session' }, 401, h);
  if (req.method !== 'POST') return json({ error: 'method' }, 405, h);

  const url = dbUrl();
  if (!url || !Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')) return json({ error: 'db not configured' }, 503, h);

  let body: any = {};
  try { body = await req.json(); } catch (_) {}
  const row = {
    id,
    nick: String(body.nick || 'Гость').slice(0, 24),
    fish: Math.max(0, Number(body.fish) || 0),
    mycr: Math.max(0, Number(body.mycr) || 0),
    level: Math.max(1, Number(body.level) || 1),
    achievements: Array.isArray(body.achievements) ? body.achievements.slice(0, 50) : [],
    last_visit: new Date(Number(body.lastVisit) || Date.now()).toISOString()
  };

  try {
    const r = await fetch(url + '/rest/v1/players?on_conflict=id', {
      method: 'POST', headers: { ...dbHeaders(), 'Prefer': 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify([row])
    });
    if (!r.ok) return json({ error: 'db error', detail: await r.text() }, 502, h);
    /* Полный гостевой снимок — чтобы прогресс с телефона можно было перенести при логине */
    if (body.state && typeof body.state === 'object' && !Array.isArray(body.state)) {
      const dump = JSON.stringify(body.state);
      if (dump.length < 900000) {
        await dbFetch('/rest/v1/guest_state?on_conflict=player_id', {
          method: 'POST',
          headers: { 'Prefer': 'resolution=merge-duplicates,return=minimal', 'Content-Type': 'application/json' },
          body: JSON.stringify([{ player_id: id, data: body.state, updated_at: new Date().toISOString() }])
        });
      }
    }
    return json({ ok: true }, 200, h);
  } catch (e) {
    return json({ error: String(e) }, 502, h);
  }
});
