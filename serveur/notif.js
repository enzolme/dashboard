// Calcul des notifications à envoyer et chiffrement « web push » (RFC 8291 et 8292). Sans dépendance.
const RELANCE = 10;
const pad = (n) => String(n).padStart(2, '0');
const utc = (k) => { const p = k.split('-').map(Number); return Date.UTC(p[0], p[1] - 1, p[2]); };
const gap = (a, b) => Math.round((utc(b) - utc(a)) / 864e5);
export const plus = (k, n) => new Date(utc(k) + n * 864e5).toISOString().slice(0, 10);
const mn = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
const isT = (t) => /^\d\d:\d\d/.test(t || '');

// Jour et minute qu'il est sur la montre de l'appareil.
export function clock(tz, at = new Date()) {
  const f = (z) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: z, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(at).map((p) => [p.type, p.value]));
  let p; try { p = f(tz || 'Europe/Paris'); } catch { p = f('Europe/Paris'); }
  return { day: p.year + '-' + p.month + '-' + p.day, min: +p.hour * 60 + +p.minute };
}

// Mêmes règles de répétition que Ev.hits dans app.js.
export function hits(e, k) {
  if ((e.x || []).includes(k) || k < e.d) return false;
  if (k === e.d) return true;
  if (!e.r || (e.u && k > e.u)) return false;
  const n = gap(e.d, k);
  return e.r === 'd' || (e.r === 'w' && n % 7 === 0) || (e.r === '2w' && n % 14 === 0) || (e.r === 'm' && +e.d.slice(8) === +k.slice(8));
}

const wait = (n) => (n < 60 ? n + ' min' : Math.floor(n / 60) + ' h' + (n % 60 ? ' ' + pad(n % 60) : ''));

// rows = [{ key, value }] du compte ; rend [{ tag, title, body, ttl }]
export function due(rows, { day, min }) {
  const of = (p) => rows.filter((r) => r.key.startsWith(p) && r.value && !r.value.del).map((r) => ({ ...r.value, id: r.key.slice(p.length) }));
  const set = of('dash:nf')[0] || {}, lead = +set.lead || 30, am = isT(set.am) ? mn(set.am) : 480;
  const evs = of('dash:ev:').filter((e) => e.d), out = [];
  for (const [k, off] of [[day, 0], [plus(day, 1), 1440]]) for (const e of evs) {
    if (!isT(e.t) || !hits(e, k)) continue;
    const left = off + mn(e.t) - min, al = +e.al || 0;
    // Rappel habituel, puis rappel en plus (e.al). 10 min de marge si un passage est manqué.
    for (const n of al > lead ? [lead, al] : [lead]) if (left > 0 && left <= n && left > n - 10) out.push({ tag: 'ev:' + e.id + ':' + k + ':' + e.t + (n === al ? ':+' : ''), title: e.title || 'Sans titre', body: (off && left >= 720 ? 'Demain' : 'Dans ' + wait(left)) + ', à ' + e.t + (isT(e.e) ? ' (jusqu’à ' + e.e + ')' : ''), ttl: left * 60, stay: al > 0 });
  }
  if (min >= am && min < am + 30) {
    const on = evs.filter((e) => hits(e, day)), hm = on.filter((e) => isT(e.t)).sort((a, b) => mn(a.t) - mn(b.t));
    const list = [
      ...hm.map((e) => e.t + '  ' + (e.title || 'Sans titre')),
      ...on.filter((e) => !isT(e.t)).map((e) => e.title || 'Sans titre'),
      ...of('dash:fi:').filter((f) => f.s === 1 && (f.re || (f.at ? plus(f.at, RELANCE) : '')) === day).map((f) => 'Relancer ' + f.n),
      ...of('dash:no:').filter((n) => n.d === day && !n.done).map((n) => 'À faire : ' + n.text)
    ].map((t) => (t.length > 90 ? t.slice(0, 89) + '…' : t));
    if (list.length) out.push({ tag: 'am:' + day, title: 'Ta journée', body: list.slice(0, 6).join('\n') + (list.length > 6 ? '\n+ ' + (list.length - 6) + (list.length > 7 ? ' autres' : ' autre') : ''), ttl: 6 * 3600 });
  }
  return out;
}

const enc = new TextEncoder();
export const b64 = (u) => btoa(String.fromCharCode(...new Uint8Array(u))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const un64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const hkdf = async (salt, ikm, info, len) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), len * 8));

export async function newKeys() {
  const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return { pub: b64(await crypto.subtle.exportKey('raw', k.publicKey)), jwk: await crypto.subtle.exportKey('jwk', k.privateKey) };
}

export async function seal(text, p256dh, auth) {
  const ua = un64(p256dh), salt = crypto.getRandomValues(new Uint8Array(16));
  const me = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const mine = new Uint8Array(await crypto.subtle.exportKey('raw', me.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []) }, me.privateKey, 256));
  const ikm = await hkdf(un64(auth), shared, cat(enc.encode('WebPush: info\0'), ua, mine), 32);
  const key = await crypto.subtle.importKey('raw', await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const iv = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, cat(enc.encode(text), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0, 65]), mine, body);
}

export async function vapid(endpoint, keys, sub) {
  const part = (o) => b64(enc.encode(JSON.stringify(o)));
  const t = part({ typ: 'JWT', alg: 'ES256' }) + '.' + part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub });
  const k = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: keys.jwk.x, y: keys.jwk.y, d: keys.jwk.d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  return 'vapid t=' + t + '.' + b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k, enc.encode(t))) + ', k=' + keys.pub;
}
