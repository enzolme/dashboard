// Fonction Supabase « dash-notif » : envoie les notifications du Dashboard.
// Appelée chaque minute par la base (en-tête x-tick), ou par l'appli pour la notification d'essai.
import postgres from 'npm:postgres@3.4.5';
import { clock, due, newKeys, seal, vapid } from './notif.js';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 1, idle_timeout: 20 });
const APP = 'https://enzolme.github.io/dashboard/';
const CORS = { 'Access-Control-Allow-Origin': 'https://enzolme.github.io', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
const say = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

let conf: any;
async function load() {
  if (conf) return conf;
  let [c] = await sql`select tick, keys from private.push_conf`;
  if (!c.keys) {
    await sql`update private.push_conf set keys = ${sql.json(await newKeys() as any)} where keys is null`;
    [c] = await sql`select tick, keys from private.push_conf`;
  }
  return conf = c;
}

async function send(s: any, n: any) {
  const r = await fetch(s.endpoint, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000),
    headers: { Authorization: await vapid(s.endpoint, conf.keys, APP), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(n.ttl), Urgency: 'high' },
    body: await seal(JSON.stringify({ title: n.title, body: n.body, tag: n.tag, stay: n.stay }), s.p256dh, s.auth)
  });
  const why = r.ok ? '' : (await r.text()).slice(0, 200);
  if (!r.ok) console.log('refus', new URL(s.endpoint).host, r.status, why);
  // L'appareil a retiré l'autorisation : on l'oublie.
  if (r.status === 404 || r.status === 410) await sql`delete from public.push_subs where endpoint = ${s.endpoint}`;
  return { status: r.status, why };
}

async function tick() {
  const subs = await sql`select * from public.push_subs`;
  let sent = 0;
  for (const uid of new Set(subs.map((s) => s.user_id))) {
    const rows = await sql`select key, value from public.kv where user_id = ${uid} and (key like 'dash:ev:%' or key like 'dash:no:%' or key like 'dash:fi:%' or key = 'dash:nf')`;
    for (const s of subs.filter((x) => x.user_id === uid)) for (const n of due(rows as any, clock(s.tz))) {
      const got = await sql`insert into private.push_sent (endpoint, tag) values (${s.endpoint}, ${n.tag}) on conflict do nothing returning tag`;
      if (!got.length) continue;
      let st = 0;
      try { st = (await send(s, n)).status; } catch (e) { console.log('panne', String(e)); }
      if (st >= 200 && st < 300) sent++;
      // Panne passagère : on réessaie à la minute suivante.
      else if (!st || st === 429 || st >= 500) await sql`delete from private.push_sent where endpoint = ${s.endpoint} and tag = ${n.tag}`;
    }
  }
  return sent;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  try {
    const c = await load();
    if (req.method === 'GET') return say({ key: c.keys.pub });
    const t = req.headers.get('x-tick');
    if (t) return t === c.tick ? say({ sent: await tick() }) : say({ error: 'refus' }, 401);
    const who = await fetch(Deno.env.get('SUPABASE_URL') + '/auth/v1/user', { headers: { apikey: req.headers.get('apikey') || '', Authorization: req.headers.get('authorization') || '' } });
    if (!who.ok) return say({ error: 'refus' }, 401);
    const uid = (await who.json()).id, { endpoint } = await req.json();
    const [s] = await sql`select * from public.push_subs where endpoint = ${String(endpoint)} and user_id = ${uid}`;
    if (!s) return say({ error: 'appareil inconnu' }, 404);
    const r = await send(s, { tag: 'essai', ttl: 300, title: 'Notifications activées', body: 'Tu seras prévenu ici avant chaque événement.' });
    return say(r, r.status < 300 ? 200 : 502);
  } catch (e) { console.error(e); return say({ error: 'panne' }, 500); }
});
