import { cookies, cors, json, sameSite, secureCookie, sign, verifyAny } from '../_shared.ts';

const NAME = 'musya_pid';
const AGE = 60 * 60 * 24 * 365;

Deno.serve(async (req: Request) => {
  const h = cors(req);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });

  const existing = await verifyAny(cookies(req, NAME));
  if (existing?.id) return json({ id: existing.id }, 200, h);

  const id = crypto.randomUUID();
  const token = await sign({ id, exp: Date.now() + AGE * 1000 });
  const set = `${NAME}=${token}; HttpOnly; SameSite=${sameSite(req)}; Path=/; Max-Age=${AGE};${secureCookie(req)}`;
  return json({ id }, 200, { ...h, 'Set-Cookie': set });
});
