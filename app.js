'use strict';
const pad = (n) => String(n).padStart(2, '0');
const keyOf = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const dateOf = (k) => { const p = k.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); };
/* ---------- Données : gardées sur l'appareil, envoyées dès qu'il y a du réseau ---------- */
const disk = (k, v) => {
  try {
    if (v === undefined) return JSON.parse(localStorage.getItem(k));
    if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v));
  } catch (e) { return null; }
};
// Une fiche = { v: contenu, t: heure de la dernière modif, d: 1 si pas encore envoyée }
const Store = {
  m: disk('dashapp:data') || {}, heard: [],
  save() { disk('dashapp:data', this.m); },
  get(k) { const r = this.m[k]; return r && !r.v.del ? r.v : null; },
  list(p) { return Object.keys(this.m).filter((k) => k.startsWith(p) && !this.m[k].v.del).map((k) => ({ ...this.m[k].v, id: k.slice(p.length) })); },
  put(k, v) { if (this.log && !(k in this.log)) this.log[k] = this.m[k] ? this.m[k].v : { del: 1 }; this.m[k] = { v, t: Date.now(), d: 1 }; this.save(); Sync.soon(900); },
  del(k) { this.put(k, { del: 1 }); },
  // Fait une action et rend de quoi l'annuler.
  act(f) { this.log = {}; f(); const was = this.log; this.log = null; return () => Object.keys(was).forEach((k) => this.put(k, was[k])); }
};
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/* ---------- Synchronisation (même compte Supabase que Suivi nutrition) ---------- */
const Sync = {
  url: 'https://gwovfllaajfdhvhlmebo.supabase.co', key: 'sb_publishable_R6LCI35pz2_igutOEZ3-Ig_JGvslAkG',
  state: 'idle', busy: false, again: false, timer: 0, onchange() {},
  sess() { return disk('dashapp:sess'); },
  set(s) { if (s !== this.state) { this.state = s; this.onchange(); } },
  head(tok) { return { apikey: this.key, Authorization: 'Bearer ' + (tok || this.key), 'Content-Type': 'application/json' }; },
  async auth(path, body) {
    const r = await fetch(this.url + '/auth/v1/' + path, { method: 'POST', headers: this.head(), body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.msg || j.error_description || j.message || 'Erreur ' + r.status); e.status = r.status; e.code = j.error_code || j.error || ''; throw e; }
    return j;
  },
  keep(j) { disk('dashapp:sess', { at: j.access_token, rt: j.refresh_token, exp: Date.now() + (j.expires_in || 3600) * 1000 - 60000, uid: j.user.id, email: j.user.email }); },
  // Renouvelle l'accès tout seul. On ne déconnecte que si le serveur refuse vraiment la session, jamais pour une panne.
  async token() {
    const fresh = async () => {
      const s = this.sess();
      if (!s) throw new Error('off');
      if (Date.now() < s.exp) return s.at;
      try { this.keep(await this.auth('token?grant_type=refresh_token', { refresh_token: s.rt })); } catch (e) {
        if (/refresh_token|session_(not_found|expired)|user_(not_found|banned)|invalid_grant/i.test(e.code + ' ' + e.message) && (e.status === 400 || e.status === 401 || e.status === 403)) { disk('dashapp:sess', null); this.set('out'); }
        throw e;
      }
      return this.sess().at;
    };
    return navigator.locks ? navigator.locks.request('dashapp-session', fresh) : fresh();
  },
  async api(path, opt = {}) {
    const r = await fetch(this.url + '/rest/v1/' + path, { ...opt, headers: { ...this.head(await this.token()), ...(opt.headers || {}) } });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.message || 'Erreur ' + r.status); }
    return r.status === 204 ? null : r.json().catch(() => null);
  },
  soon(ms) { if (!this.sess()) return; clearTimeout(this.timer); this.timer = setTimeout(() => this.run(), ms); },
  async run() {
    if (!this.sess()) return this.set('out');
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    try {
      const seen = disk('dashapp:seen') || {};
      const list = await this.api('kv?select=key,updated_at&key=like.dash:*');
      const need = list.filter((r) => seen[r.key] !== r.updated_at).map((r) => r.key);
      const got = [];
      for (let i = 0; i < need.length; i += 80) {
        const part = need.slice(i, i + 80).map((k) => '"' + k.replace(/"/g, '\\"') + '"').join(',');
        got.push(...await this.api('kv?select=key,value,updated_at&key=in.' + encodeURIComponent('(' + part + ')')));
      }
      const news = got.filter((r) => {
        const t = r.value._t || Date.parse(r.updated_at), mine = Store.m[r.key];
        return !(mine && mine.d && mine.t >= t) && !(mine && JSON.stringify(mine.v) === JSON.stringify({ ...r.value, _t: undefined }));
      });
      const take = () => {
        for (const r of news) { const { _t, ...v } = r.value; Store.m[r.key] = { v, t: _t || Date.parse(r.updated_at) }; }
        for (const r of got) seen[r.key] = r.updated_at;
        Store.save(); disk('dashapp:seen', seen);
      };
      if (news.length) Store.heard.forEach((f) => f(take)); else take();
      const out = Object.keys(Store.m).filter((k) => Store.m[k].d);
      for (let i = 0; i < out.length; i += 100) {
        const part = out.slice(i, i + 100), sent = {}, uid = this.sess().uid, now = new Date().toISOString();
        const body = part.map((k) => { sent[k] = Store.m[k].t; return { user_id: uid, key: k, value: { ...Store.m[k].v, _t: Store.m[k].t }, updated_at: now }; });
        const back = await this.api('kv?on_conflict=user_id,key&select=key,updated_at', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=representation' }, body: JSON.stringify(body) });
        for (const k of part) if (Store.m[k].t === sent[k]) delete Store.m[k].d;
        for (const r of back || []) seen[r.key] = r.updated_at;
        Store.save(); disk('dashapp:seen', seen);
      }
      await Nut.pull();
      disk('dashapp:last', Date.now());
      Live.open();
      Push.keep();
      this.err = '';
      this.set('ok');
    } catch (e) {
      this.err = e.message;
      this.set(!this.sess() ? 'out' : navigator.onLine ? 'err' : 'offline');
    } finally {
      this.busy = false;
      if (this.again) { this.again = false; this.soon(300); }
    }
  },
  start() {
    this.set(this.sess() ? 'idle' : 'out');
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    const go = () => this.soon(100);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) go(); });
    addEventListener('focus', go); addEventListener('online', go); addEventListener('offline', () => { if (this.sess()) this.set('offline'); });
    setInterval(() => { if (!document.hidden) go(); }, 20000); // secours si le direct est coupé
    go();
  }
};

/* ---------- Repas et pesées de Suivi nutrition (lecture seule) ---------- */
const Nut = {
  c: disk('dashapp:nut2') || { seen: {}, days: {}, goal: 140, sup: null },
  async pull() {
    const d = new Date(); d.setDate(d.getDate() - 45);
    const list = await Sync.api('kv?select=key,updated_at&or=' + encodeURIComponent('(and(key.like.nt:day-*,key.gte.nt:day-' + keyOf(d) + '),key.eq.nt:settings,key.eq.nt:supps)'));
    const need = list.filter((r) => this.c.seen[r.key] !== r.updated_at).map((r) => '"' + r.key + '"');
    if (!need.length) return;
    const rows = await Sync.api('kv?select=key,value,updated_at&key=in.' + encodeURIComponent('(' + need.join(',') + ')'));
    for (const r of rows) {
      this.c.seen[r.key] = r.updated_at;
      if (r.key === 'nt:settings') { this.c.goal = +((r.value.goals || {}).p) || 140; continue; }
      if (r.key === 'nt:supps') { this.c.sup = r.value.items || null; continue; }
      const t = { kcal: 0, p: 0, c: 0, f: 0, sel: 0, k: 0 };
      for (const e of r.value.entries || []) for (const k in t) t[k] += (+(e.v && e.v[k]) || 0) * (+e.g || 0) / 100;
      this.c.days[r.key.slice(7)] = { ...t, n: (r.value.entries || []).length, kg: +r.value.kg || 0, skip: r.value.skip || [] };
    }
    disk('dashapp:nut2', this.c);
    Store.heard.forEach((f) => f(() => {}));
  },
  // Repas du jour plus les compléments que Nutrition compte elle-même (liste par défaut tant qu'elle n'y a pas été modifiée).
  day(k) {
    const d = this.c.days[k] || { kcal: 0, p: 0, c: 0, f: 0, sel: 0, k: 0, n: 0, kg: 0, skip: [] }, o = { ...d };
    for (const s of this.c.sup || [{ id: 'o3', from: '2026-12-22', v: { kcal: 36, f: 4 } }]) if (!s.off && k >= s.from && !d.skip.includes(s.id)) for (const x of ['kcal', 'p', 'c', 'f', 'sel', 'k']) o[x] += +(s.v || {})[x] || 0;
    return o;
  },
  clear() { this.c = { seen: {}, days: {}, goal: 140, sup: null }; disk('dashapp:nut2', null); }
};
/* ---------- Notifications : le serveur les envoie même appli fermée (voir serveur/) ---------- */
const Push = {
  key: 'BOv3eZgiXpUtQRDwALMl4IFS8ZqA5TQzRfI50F4zhk4V_gncDmQBs58bADwmOPc1ru0Ev8oi-lJx_oHRSIiFUeg',
  ios: /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
  can: 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
  // 'on', 'off', 'non' (refusées), 'icone' (iPhone hors écran d'accueil) ou 'pas' (navigateur sans notifications)
  state() { return !this.can ? (this.ios && !navigator.standalone ? 'icone' : 'pas') : Notification.permission === 'denied' ? 'non' : disk('dashapp:push') && Notification.permission === 'granted' ? 'on' : 'off'; },
  set() { return { lead: 30, am: '08:00', ...Store.get('dash:nf') }; },
  async save() {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: this.key });
    const { endpoint, keys } = sub.toJSON();
    await Sync.api('push_subs?on_conflict=endpoint', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify([{ endpoint, user_id: Sync.sess().uid, p256dh: keys.p256dh, auth: keys.auth, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Paris', updated_at: new Date().toISOString() }]) });
    disk('dashapp:push', endpoint);
    return endpoint;
  },
  async test() {
    const r = await fetch(Sync.url + '/functions/v1/dash-notif', { method: 'POST', headers: Sync.head(await Sync.token()), body: JSON.stringify({ endpoint: await this.save() }) });
    if (!r.ok) throw new Error('l’envoi a échoué (' + r.status + ')');
  },
  async on() {
    if (await Notification.requestPermission() !== 'granted') return false;
    await this.test();
    return true;
  },
  async off() {
    const ep = disk('dashapp:push');
    if (!ep) return;
    await Sync.api('push_subs?endpoint=eq.' + encodeURIComponent(ep), { method: 'DELETE' });
    disk('dashapp:push', null);
    const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
  },
  // Une fois par ouverture : garde l'adresse de l'appareil et son fuseau horaire à jour.
  keep() { if (this.kept || this.state() !== 'on') return; this.kept = true; this.save().catch(() => { this.kept = false; }); }
};
/* ---------- Temps réel : le serveur prévient dès qu'une fiche change ---------- */
const Live = {
  ws: null, beat: 0, wait: 1000,
  async open() {
    if (this.ws || !Sync.sess() || document.hidden) return;
    try {
      const tok = await Sync.token(), ws = this.ws = new WebSocket(Sync.url.replace('https', 'wss') + '/realtime/v1/websocket?apikey=' + Sync.key + '&vsn=1.0.0');
      let n = 1; const send = (topic, event, payload) => { if (ws.readyState === 1) ws.send(JSON.stringify({ topic, event, payload, ref: String(n++), join_ref: '1' })); };
      ws.onopen = () => {
        send('realtime:dash', 'phx_join', { config: { broadcast: { self: false }, presence: { key: '' }, postgres_changes: [{ event: '*', schema: 'public', table: 'kv', filter: 'user_id=eq.' + Sync.sess().uid }] }, access_token: tok });
        this.beat = setInterval(async () => { send('phoenix', 'heartbeat', {}); try { send('realtime:dash', 'access_token', { access_token: await Sync.token() }); } catch (e) { /* la synchro normale s'en occupe */ } }, 25000);
      };
      ws.onmessage = (m) => { let j; try { j = JSON.parse(m.data); } catch (e) { return; } if (j.event === 'postgres_changes') Sync.soon(60); if (j.event === 'system' && j.payload && j.payload.status === 'ok') { this.on = true; this.wait = 1000; } };
      ws.onclose = () => { clearInterval(this.beat); this.on = false; if (this.ws === ws) this.ws = null; this.wait = Math.min(60000, this.wait * 2); setTimeout(() => this.open(), this.wait); };
    } catch (e) { this.ws = null; }
  },
  close() { const w = this.ws; this.ws = null; if (w) w.close(); }
};

/* ---------- Dates et petits outils ---------- */
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const fr = (d, o) => d.toLocaleDateString('fr-FR', o);
const plus = (k, n) => { const d = dateOf(k); d.setDate(d.getDate() + n); return keyOf(d); };
const gap = (a, b) => Math.round((dateOf(b) - dateOf(a)) / 864e5);
const hm = (m) => pad(Math.floor(m / 60)) + ':' + pad(m % 60);
const hh = (m) => Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + pad(m % 60) : '');
const mn = (t) => { const q = String(t).split(':').map(Number); return (q[0] || 0) * 60 + (q[1] || 0); };
const nf = (x, n = 0) => x.toLocaleString('fr-FR', { maximumFractionDigits: n }).replace(/\u202f/g, '\u00a0');
const near = (k, today) => { const n = gap(today, k); return n === 0 ? 'Aujourd’hui' : n === 1 ? 'Demain' : n === -1 ? 'Hier' : n > 1 && n < 7 ? cap(fr(dateOf(k), { weekday: 'long' })) : fr(dateOf(k), { day: 'numeric', month: 'short' }); };
const linkIn = (t) => { const m = t.match(/https?:\/\/\S+/); return m ? m[0] : ''; };
const strip = ({ id, ...v }) => v;

const I = {
  jour: 'M4 11l8-7 8 7v9h-6v-6h-4v6H4z', cal: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', prog: 'M3 17l6-6 4 4 8-8M15 7h6v6', listes: 'M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01',
  sport: 'M3 9v6M6 6v12M18 6v12M21 9v6M6 12h12', cours: 'M4 5h6a2 2 0 0 1 2 2v13a2 2 0 0 0-2-2H4zM20 5h-6a2 2 0 0 0-2 2v13a2 2 0 0 1 2-2h6z', important: 'M12 4v10M12 19v.5', perso: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-5 4-7 8-7s8 2 8 7',
  stage: 'M4 8h16v12H4zM9 8V5h6v3M4 13h16', back: 'M15 5l-7 7 7 7', next: 'M9 5l7 7-7 7', plus: 'M12 5v14M5 12h14', x: 'M6 6l12 12M18 6L6 18', link: 'M8 16L18 6M10 6h8v8', rep: 'M4 11a7 7 0 0 1 12-4l3 3M20 13a7 7 0 0 1-12 4l-3-3M19 5v5h-5M5 19v-5h5', check: 'M5 13l4 4L19 7'
};
const KINDS = { sport: 'Sport', cours: 'Cours', important: 'Important', perso: 'Perso' };
// Deuxième rappel, en minutes avant l'événement.
const RAPS = [[0, 'Pas de rappel en plus'], [120, 'Rappel en plus 2 h avant'], [180, 'Rappel en plus 3 h avant'], [360, 'Rappel en plus 6 h avant'], [720, 'Rappel en plus 12 h avant'], [1440, 'Rappel en plus la veille']];
const REPS = [['', 'Ne se répète pas'], ['d', 'Tous les jours'], ['w', 'Toutes les semaines'], ['2w', 'Toutes les 2 semaines'], ['m', 'Tous les mois']];
const STEPS = ['À envoyer', 'Envoyée', 'À relancer', 'Réponse', 'Refus'];
const RELANCE = 10;
const LINKS = [
  ['Muscu', 'https://enzolme.github.io/muscu/', I.sport],
  ['Nutrition', 'https://enzolme.github.io/nutrition/', 'M12 7c-3-2-7 0-7 5s3 9 5 9c1 0 1-.5 2-.5s1 .5 2 .5c2 0 5-4 5-9s-4-7-7-5zM12 7c0-2 1-4 3-4'],
  ['Moodle', 'https://moodle.unistra.fr', 'M2 9l10-5 10 5-10 5zM6 11v5c3 3 9 3 12 0v-5'],
  ['Partage', 'https://partage.unistra.fr', 'M16 12a4 4 0 1 0-8 0 4 4 0 0 0 8 0zM16 8v5a2.5 2.5 0 0 0 5 0v-1a9 9 0 1 0-4 7.5'],
  ['Gmail', 'https://mail.google.com', 'M3 6h18v12H3zM3 7l9 7 9-7'],
  ['LinkedIn', 'https://www.linkedin.com', 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20c0-4 3-6 6-6s6 2 6 6M16 5a3 3 0 0 1 0 6M18 14c2 1 3 3 3 6'],
  ['GitHub', 'https://github.com/enzolme', 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16'],
  ['YouTube', 'https://www.youtube.com', 'M4 5h16v14H4zM10 9l5 3-5 3z']
];
// Compléments à cocher chaque jour
const COMP = [
  ['o3', 'Oméga-3', 'M12 3c4 5 6 8 6 11.5a6 6 0 0 1-12 0C6 11 8 8 12 3zM9.5 14.5a2.5 2.5 0 0 0 2.5 2.5'],
  ['vi', 'Vitamines', 'M10.5 20.5a5 5 0 0 1-7-7l10-10a5 5 0 0 1 7 7zM8.5 8.5l7 7'],
  ['cr', 'Créatine', 'M5 4h14v4H5zM6.5 8v10a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2V8M6.5 13h11']
];
const TABS = [['jour', 'Jour'], ['cal', 'Agenda'], ['prog', 'Courbes'], ['listes', 'Listes']];
// h('div.a.b', { props }, enfants…)
const h = (tag, p, ...kids) => { if (typeof tag !== 'string') return React.createElement(tag, p, ...kids); const [t, ...c] = tag.split('.'); return React.createElement(t, { ...p, ...(c.length || (p && p.className) ? { className: [...c, p && p.className].filter(Boolean).join(' ') } : {}) }, ...kids); };
const btn = (cls, onClick, p, ...kids) => h('button' + cls, { type: 'button', onClick, ...p }, ...kids);
const ic = (d) => h('svg.ic', { viewBox: '0 0 24 24', 'aria-hidden': true }, h('path', { d }));
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- Agenda : événements, répétitions ---------- */
const Ev = {
  hits(e, k) {
    if ((e.x || []).includes(k) || k < e.d) return false;
    if (k === e.d) return true;
    if (!e.r || (e.u && k > e.u)) return false;
    const n = gap(e.d, k);
    return e.r === 'd' || (e.r === 'w' && n % 7 === 0) || (e.r === '2w' && n % 14 === 0) || (e.r === 'm' && +e.d.slice(8) === +k.slice(8));
  },
  // Tout ce qui tombe un jour donné : événements, tâches datées, relances de stage.
  on(k) {
    const o = Store.list('dash:ev:').filter((e) => e.d && this.hits(e, k)).map((e) => {
      const a = e.t ? mn(e.t) : null, b = e.t ? (e.e ? mn(e.e) : a + 60) : null;
      return { id: e.id, src: e, day: k, title: e.title, k: KINDS[e.k] ? e.k : 'perso', a, d: a == null ? 0 : Math.max(15, Math.min(1440, b > a ? b : 1440) - a), rep: !!e.r };
    });
    const f = Store.list('dash:fi:').filter((x) => x.s === 1 && reOf(x) === k).map((x) => ({ id: 'f' + x.id, firm: x.id, day: k, title: 'Relancer ' + x.n, k: 'stage', a: null }));
    const n = Store.list('dash:no:').filter((x) => x.d === k).map((x) => ({ id: 'n' + x.id, note: x, day: k, title: x.text, done: !!x.done, k: 'todo', a: null }));
    return [...f, ...o.filter((e) => e.a == null), ...n, ...o.filter((e) => e.a != null).sort((x, y) => x.a - y.a || y.d - x.d)];
  }
};
const reOf = (f) => f.re || (f.at ? plus(f.at, RELANCE) : '');
const stepOf = (f, today) => (f.s === 1 && reOf(f) && reOf(f) <= today ? 2 : f.s || 0);
const FREE = { on: false, id: null, src: null, t: '', a: '12:00', b: '13:00', all: false, k: 'perso', r: '', u: '', al: 0, day: '', one: true };

class Dash extends React.Component {
  constructor(p) {
    super(p);
    this.root = (el) => { this.el = el; };
    this.state = { rev: 0, now: new Date(), v: 'jour', was: 0, mo: 0, open: null, f: FREE, pg: 'kcal', len: 30, at: null, sub: 'stage', todo: '', todoD: '', firm: '', buy: '', filt: -1, ed: null, sheet: !Sync.sess(), email: '', msg: '', toast: null, drag: null };
  }
  componentDidMount() {
    setInterval(() => { const n = new Date(); if (n.getMinutes() !== this.state.now.getMinutes()) this.setState({ now: n }); }, 4000);
    document.addEventListener('visibilitychange', () => { if (document.hidden) Live.close(); else { this.setState({ now: new Date() }); Live.open(); } });
    Sync.onchange = () => this.setState((s) => ({ rev: s.rev + 1 }));
    Store.heard.push((take) => { this.flip(); take(); this.setState((s) => ({ rev: s.rev + 1 })); });
    const start = () => { if (this.begun) return; this.begun = true; this.el.classList.remove('boot'); if (!this.state.sheet) this.morph(this.view(), this.ball(), 260); };
    if (document.fonts) document.fonts.load('300 40px Geist').then(start, start);
    setTimeout(start, 900);
    Sync.start();
  }
  view() { return this.el.querySelector('[data-view]'); }

  /* ----- Transition : la page se défait en points qui dessinent la suivante ----- */
  trace(v) {
    const W = this.el.offsetWidth, H = this.el.offsetHeight, S = 0.5, cv = this.tc || (this.tc = document.createElement('canvas'));
    cv.width = Math.ceil(W * S); cv.height = Math.ceil(H * S);
    const c = cv.getContext('2d', { willReadFrequently: true }), box = this.el.getBoundingClientRect(); c.setTransform(S, 0, 0, S, -box.left * S, -box.top * S); c.fillStyle = c.strokeStyle = '#fff';
    const path = (q, r) => { c.beginPath(); if (c.roundRect) c.roundRect(q.left, q.top, q.width, q.height, Math.max(0, Math.min(r, q.width / 2, q.height / 2))); else c.rect(q.left, q.top, q.width, q.height); };
    const hid = (n) => { const l = n.closest('.scr'); if (!l) return false; const a = n.getBoundingClientRect(), b = l.getBoundingClientRect(); return a.bottom > b.bottom + 2 || a.top < b.top - 2; };
    v.querySelectorAll('.pan,.rd,.box').forEach((n) => { const q = n.getBoundingClientRect(); if (!q.width || hid(n)) return; path(q, parseFloat(getComputedStyle(n).borderTopLeftRadius) || 0); c.lineWidth = n.matches('.pan') ? 3.2 : 2; c.stroke(); });
    v.querySelectorAll('.bar i,.seg .on').forEach((n) => { const q = n.getBoundingClientRect(); if (q.height) { path(q, 5); c.fill(); } });
    const w = document.createTreeWalker(v, NodeFilter.SHOW_TEXT), g = document.createRange(); c.textBaseline = 'alphabetic';
    while (w.nextNode()) {
      const n = w.currentNode, t = n.data.trim(); if (!t || hid(n.parentElement)) continue; const s = getComputedStyle(n.parentElement), f = parseFloat(s.fontSize); if (f < 18) continue;
      g.selectNodeContents(n); const q = g.getBoundingClientRect(); if (!q.width) continue;
      c.font = s.fontWeight + ' ' + f + 'px ' + s.fontFamily; if ('letterSpacing' in c) c.letterSpacing = s.letterSpacing === 'normal' ? '0px' : s.letterSpacing;
      const m = c.measureText(t), up = m.fontBoundingBoxAscent || f * 0.95, dn = m.fontBoundingBoxDescent || f * 0.25; c.fillText(t, q.left, q.top + q.height * up / (up + dn), q.width + 4);
    }
    const d = c.getImageData(0, 0, cv.width, cv.height).data, o = [];
    for (let y = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++) if (d[(y * cv.width + x) * 4 + 3] > 110) o.push([x / S, y / S]);
    return this.pick(o);
  }
  pick(o) {
    const N = this.el.offsetWidth < 760 ? 2200 : 4600, L = o.length || 1, a = Array.from({ length: N }, (_, i) => o[Math.floor(((i * 0.618034) % 1) * L)] || [0, 0]);
    return a.sort((p, q) => Math.floor(p[0] / 70) - Math.floor(q[0] / 70) || p[1] - q[1]);
  }
  ball() {
    const W = this.el.offsetWidth, H = this.el.offsetHeight, R = Math.min(W, H) * 0.27, o = [];
    for (let i = 0; i < 6000; i++) { const y = 1 - (2 * i + 1) / 6000, q = Math.sqrt(1 - y * y), a = i * 2.399963; o.push([W / 2 + Math.cos(a) * q * R, H * 0.46 + y * R]); }
    return this.pick(o);
  }
  ghost(v) {
    const m = v.parentElement, d = document.createElement('div'); d.className = 'gst'; d.setAttribute('aria-hidden', 'true'); d.inert = true;
    d.style.cssText = 'left:' + m.offsetLeft + 'px;top:' + m.offsetTop + 'px;width:' + m.offsetWidth + 'px;height:' + m.offsetHeight + 'px';
    const c = v.cloneNode(true); c.removeAttribute('data-view'); d.appendChild(c); this.el.appendChild(d);
    d.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 130, easing: 'ease-out', fill: 'forwards' }).onfinish = () => d.remove(); setTimeout(() => d.remove(), 500);
  }
  morph(v, from, hold = 0) {
    if (!v || !from || calm()) return;
    const cv = this.el.querySelector('.cv'), c = cv.getContext('2d'), W = this.el.offsetWidth, H = this.el.offsetHeight, k = Math.min(2, devicePixelRatio || 1), to = this.trace(v), T = 1200, A = W < 760 ? 34 : 70;
    cv.width = Math.round(W * k); cv.height = Math.round(H * k); cancelAnimationFrame(this.raf);
    v.animate([{ opacity: 0 }, { opacity: 0, offset: (hold + T * 0.55) / (hold + T) }, { opacity: 1, offset: (hold + T * 0.92) / (hold + T) }, { opacity: 1 }], { duration: hold + T, fill: 'backwards' });
    this.P = from.map((p, i) => ({ x: p[0], y: p[1], a: p, b: to[i], d: ((i * 0.754877) % 1) * 0.1 }));
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.max(0, now - t0), u = (t - hold) / T; if (u >= 1) { c.clearRect(0, 0, cv.width, cv.height); this.raf = 0; return; }
      c.setTransform(k, 0, 0, k, 0, 0); c.clearRect(0, 0, W, H); c.fillStyle = '#e8d9b8'; c.globalAlpha = Math.min(1, hold ? t / 140 : 1) * Math.min(1, Math.max(0, (1 - u) / 0.3)) * 0.92;
      for (const p of this.P) {
        const w = Math.max(0, Math.min(1, (u - p.d) / 0.74)), e = 1 - Math.pow(1 - w, 2.2), s = Math.sin(Math.PI * e), x = p.a[0] + (p.b[0] - p.a[0]) * e, y = p.a[1] + (p.b[1] - p.a[1]) * e;
        p.x = x + s * A * Math.sin(y * 0.011 + u * 3); p.y = y + s * A * Math.sin(x * 0.008 - u * 4); const z = 1.7 + s * (0.5 + 0.9 * Math.sin(x * 0.01 + y * 0.013)); c.fillRect(p.x - z / 2, p.y - z / 2, z, z);
      }
      this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }
  go(v, more) {
    const o = TABS.findIndex((t) => t[0] === this.state.v), nv = { toast: null, v, was: o, open: null, f: FREE, at: null, ed: null, ...more };
    if (v === this.state.v) { this.setState({ ...nv, was: this.state.was }); return; }
    const el = this.view();
    if (!calm()) { this.pend = this.raf ? this.P.map((q) => [q.x, q.y]) : this.trace(el); this.ghost(el); }
    this.setState(nv);
  }
  /* Les lignes de liste glissent vers leur nouvelle place. */
  flip() { if (calm() || !this.el) return; this.fl = {}; this.el.querySelectorAll('[data-f]').forEach((n) => { const b = n.getBoundingClientRect(); this.fl[n.dataset.f] = [b.left, b.top]; }); }
  componentDidUpdate(pp, ps) {
    if (this.pend) { const p = this.pend; this.pend = null; this.fl = null; this.morph(this.view(), p); return; }
    if (calm()) return;
    if (this.fl) {
      const w = this.fl; this.fl = null;
      this.el.querySelectorAll('[data-f]').forEach((n) => { const o = w[n.dataset.f], b = n.getBoundingClientRect(); if (!b.width) return; if (!o) { n.animate([{ opacity: 0, transform: 'scale(.92)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'ease-out' }); return; } const x = o[0] - b.left, y = o[1] - b.top; if (Math.abs(x) + Math.abs(y) > 2) n.animate([{ transform: 'translate(' + x + 'px,' + y + 'px)' }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.3,1.1,.35,1)' }); });
    }
    if (ps.mo !== this.state.mo) this.el.querySelectorAll('.dy').forEach((n, i) => n.animate([{ opacity: 0, transform: 'translateX(' + (this.state.mo > ps.mo ? 50 : -50) + 'px)' }, { opacity: 1, transform: 'none' }], { duration: 260, delay: (i % 7) * 12, easing: 'ease-out', fill: 'backwards' }));
    if ((ps.pg !== this.state.pg || ps.len !== this.state.len) && this.state.v === 'prog') this.el.querySelectorAll('.bar i').forEach((n, i) => n.animate([{ transform: 'scaleY(0)' }, { transform: 'none' }], { duration: 420, delay: i * 8, easing: 'cubic-bezier(.2,1.1,.4,1)', fill: 'backwards' }));
  }
  /* Une action sur les données, avec « Annuler » si elle retire ou déplace quelque chose. */
  act(f, msg, more) {
    this.flip(); const undo = Store.act(f);
    clearTimeout(this.tt); if (msg) this.tt = setTimeout(() => this.setState({ toast: null }), 6000);
    this.setState((s) => ({ rev: s.rev + 1, ...(msg ? { toast: { msg, undo: () => { this.flip(); undo(); this.setState((z) => ({ toast: null, rev: z.rev + 1 })); } } } : {}), ...more }));
  }

  /* ----- Journée ----- */
  openDay(key, e, f) {
    const v = this.view(), q = e && e.currentTarget.getBoundingClientRect(), b = v.getBoundingClientRect();
    this.from = q ? 'inset(' + [q.top - b.top, b.right - q.right, b.bottom - q.bottom, q.left - b.left].map((x) => Math.max(0, x) + 'px').join(' ') + ' round 22px)' : null;
    this.setState({ open: key, f: { ...FREE, ...f } }, () => { const d = this.el.querySelector('.dv'); if (d && this.from && !calm()) d.animate([{ clipPath: this.from, backgroundColor: '#2a2826' }, { clipPath: 'inset(0px 0px 0px 0px round 32px)', backgroundColor: '#1c1c1b' }], { duration: 320, easing: 'cubic-bezier(.3,.9,.2,1)' }); });
  }
  closeDay() {
    const d = this.el.querySelector('.dv'), end = () => this.setState({ open: null, f: FREE });
    if (!d || !this.from || calm()) return end();
    d.animate([{ clipPath: 'inset(0px 0px 0px 0px round 32px)', opacity: 1 }, { clipPath: this.from, opacity: 0.2 }], { duration: 200, easing: 'cubic-bezier(.5,0,.3,1)', fill: 'forwards' }).onfinish = end;
  }
  edit(o) {
    if (o.firm) return this.go('listes', { sub: 'stage', ed: o.firm, filt: -1 });
    const e = o.src;
    this.setState({ f: { on: true, id: e.id, src: o, t: e.title, a: o.a == null ? '12:00' : hm(o.a), b: o.a == null ? '13:00' : hm(Math.min(1439, o.a + o.d)), all: o.a == null, k: o.k, r: e.r || '', u: e.u || '', al: e.al || 0, day: o.day, one: !!e.r } });
  }
  save(ev) {
    ev.preventDefault();
    const { f, open } = this.state, title = f.t.trim();
    if (!title) { const i = this.el.querySelector('.fm input'); if (i) i.focus(); return; }
    const day = f.day || open, a = mn(f.a || '12:00'), b = mn(f.b || ''), time = f.all ? { t: '' } : { t: hm(a), e: hm(b > a ? b : Math.min(1439, a + 60)) };
    const base = { title, k: f.k, ...time, ...(f.al && !f.all ? { al: f.al } : {}) }, rep = f.r ? { r: f.r, ...(f.u && f.u >= day ? { u: f.u } : {}) } : {}, next = { f: FREE, open: day };
    if (f.id == null) return this.act(() => Store.put('dash:ev:' + newId(), { d: day, ...base, ...rep }), '', next);
    const old = f.src.src;
    if (old.r && f.one) return this.act(() => { Store.put('dash:ev:' + f.id, { ...strip(old), x: [...(old.x || []), f.src.day] }); Store.put('dash:ev:' + newId(), { d: day, ...base }); }, 'Modifié ce jour seulement', next);
    // Toute la série : si le jour change, le départ de la série se décale d'autant.
    const d = plus(old.d, gap(f.src.day, day)), x = (old.x || []).map((k) => plus(k, gap(f.src.day, day)));
    this.act(() => Store.put('dash:ev:' + f.id, { d, ...base, ...rep, ...(f.r && x.length ? { x } : {}) }), old.r ? 'Série modifiée' : '', next);
  }
  remove() {
    const { f } = this.state, old = f.src.src;
    if (old.r && f.one) this.act(() => Store.put('dash:ev:' + f.id, { ...strip(old), x: [...(old.x || []), f.src.day] }), 'Retiré ce jour seulement', { f: FREE });
    else this.act(() => Store.del('dash:ev:' + f.id), old.r ? 'Série supprimée' : 'Supprimé', { f: FREE });
  }
  move(o, day, a) {
    if (o.note) { if (day !== o.day) this.act(() => Store.put('dash:no:' + o.note.id, { ...strip(o.note), d: day }), 'Déplacé : ' + near(day, keyOf(new Date())).toLowerCase()); return; }
    const e = o.src, time = a == null || o.a == null ? { t: e.t || '', ...(e.e ? { e: e.e } : {}) } : { t: hm(a), e: hm(Math.min(1439, a + o.d)) };
    if (day === o.day && time.t === (e.t || '')) return;
    const { r, u, x, ...one } = strip(e), msg = 'Déplacé : ' + near(day, keyOf(new Date())).toLowerCase() + (time.t ? ', ' + hh(mn(time.t)) : '') + (e.r ? ' (ce jour seulement)' : '');
    this.act(() => { if (e.r) { Store.put('dash:ev:' + e.id, { ...strip(e), x: [...(x || []), o.day] }); Store.put('dash:ev:' + newId(), { ...one, ...time, d: day }); } else Store.put('dash:ev:' + e.id, { ...strip(e), ...time, d: day }); }, msg, { f: FREE });
  }
  /* Glisser : dans la journée (heure), sur la bande de la semaine ou sur une case du mois (jour). */
  grab(o, e, mode, H0, H1) {
    if (e.button || o.firm || (mode === 'month' && e.pointerType !== 'mouse')) return;
    const x0 = e.clientX, y0 = e.clientY, tk = this.el.querySelector('.tk'), r = mode === 'day' ? tk.getBoundingClientRect() : null; let on = false, a = o.a, day = o.day, over = false;
    const mv = (m) => {
      if (!on && Math.hypot(m.clientX - x0, m.clientY - y0) < 6) return; on = true; this.dragged = true; m.preventDefault();
      const t = document.elementsFromPoint(m.clientX, m.clientY).map((n) => n.closest && n.closest(mode === 'day' ? '.wk' : '.dy')).find(Boolean); over = !!t; day = t ? t.dataset.key : o.day;
      if (mode === 'day' && o.a != null) a = Math.max(0, Math.min(1440 - o.d, Math.round((o.a + (m.clientY - y0) / r.height * (H1 - H0)) / 15) * 15));
      this.setState({ drag: { id: o.id, a: t && mode === 'day' ? o.a : a, day, x: m.clientX, y: m.clientY, t: o.title, fly: mode === 'month' || !!t || o.a == null, over: t ? day : null } });
    };
    const up = (m) => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); if (!on) return; setTimeout(() => { this.dragged = false; }, 30); this.setState({ drag: null }); if (m.type === 'pointerup') this.move(o, day, over ? o.a : a); };
    addEventListener('pointermove', mv, { passive: false }); addEventListener('pointerup', up); addEventListener('pointercancel', up);
  }
  tap(f) { return (e) => { if (this.dragged) { e.preventDefault(); e.stopPropagation(); return; } f(e); }; }

  /* ----- Listes ----- */
  addTodo(e) { e.preventDefault(); const { todo, todoD } = this.state, t = todo.trim(); if (t) this.act(() => Store.put('dash:no:' + newId(), { text: t, at: Date.now(), ...(todoD ? { d: todoD } : {}) }), '', { todo: '', todoD: '' }); }
  /* Lignes « DASH|… » préparées par Claude, à coller dans « À faire ». */
  paste(e) {
    const today = keyOf(new Date()), rows = e.clipboardData.getData('text').split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('DASH|')).map((l) => l.split('|').map((x) => x.trim()));
    if (!rows.length) return; e.preventDefault(); const isD = (x) => /^\d{4}-\d\d-\d\d$/.test(x || '');
    this.act(() => rows.forEach(([, what, ...a]) => {
      if (what === 'event' && isD(a[0])) { const [t, fin] = (a[1] || '').split('-'), [k, rep] = (a[2] || '').split('+'); Store.put('dash:ev:' + newId(), { d: a[0], t: t || '', ...(fin ? { e: fin } : {}), k: KINDS[k] ? k : 'perso', title: a.slice(3).join('|') || 'Sans titre', ...(REPS.some((x) => x[0] && x[0] === rep) ? { r: rep } : {}) }); }
      else if (what === 'note' && a[0]) { const d = isD(a[a.length - 1]) ? a.pop() : ''; Store.put('dash:no:' + newId(), { text: a.join('|'), at: Date.now(), ...(d ? { d } : {}) }); }
      else if (what === 'achat' && a[0]) Store.put('dash:bu:' + newId(), { name: a[0], at: Date.now() });
      else if (what === 'stage' && a[0]) Store.put('dash:fi:' + newId(), { n: a[0], s: Math.min(4, +a[1] || 0), at: isD(a[2]) ? a[2] : today });
    }), rows.length + (rows.length > 1 ? ' lignes ajoutées' : ' ligne ajoutée'));
  }
  async login(e) {
    e.preventDefault();
    const f = e.target, email = f.elements.email.value.trim(), pw = f.elements.password.value;
    this.setState({ msg: 'Connexion…' });
    try {
      Sync.keep(await Sync.auth('token?grant_type=password', { email, password: pw }));
      f.reset(); disk('dashapp:seen', null); Nut.clear();
      await Sync.run();
      if (Sync.state === 'ok') this.setState({ sheet: Push.state() === 'off', msg: '' }); else this.setState({ msg: 'Connecté, mais la synchro a échoué : ' + Sync.err });
    } catch (x) {
      this.setState({ msg: /invalid login/i.test(x.message) ? 'E-mail ou mot de passe incorrect.' : navigator.onLine ? x.message : 'Pas de réseau, réessaie dans un instant.' });
    }
  }

  /* ---------- Affichage ---------- */
  render() {
    const s = this.state, i = TABS.findIndex((t) => t[0] === s.v), fwd = i > s.was, n = TABS.length;
    return h('div.app.boot', { ref: this.root },
      h('canvas.cv', { 'aria-hidden': true }),
      h('main', null, h('section.view.v-' + s.v, { key: s.v, 'data-view': true, 'aria-label': TABS[i][1] }, this[s.v]())),
      h('nav.tabs', { 'aria-label': 'Pages' }, h('div.tabw', null,
        h('span.drop', { className: fwd ? 'fw' : 'bw', 'aria-hidden': true, style: { left: (i / n) * 100 + '%', right: ((n - 1 - i) / n) * 100 + '%' } }),
        TABS.map(([k, name]) => btn('.tab', () => this.go(k), { key: k, className: k === s.v ? 'on' : '', 'aria-current': k === s.v ? 'page' : undefined }, ic(I[k]), name)))),
      s.drag && s.drag.fly && h('div.fly', { style: { left: s.drag.x + 'px', top: s.drag.y + 'px' } }, s.drag.t),
      s.toast && h('div.toast', { role: 'status', key: s.toast.msg }, h('span', null, s.toast.msg), btn('', s.toast.undo, null, 'Annuler')),
      s.sheet && this.sheet());
  }
  dateBtn(v, put, name) {
    const today = keyOf(this.state.now);
    return h('label.dbt', { className: v ? (v < today ? 'has late' : 'has') : '', onClick: (e) => { const i = e.currentTarget.querySelector('input'); if (e.target !== i) e.preventDefault(); try { i.showPicker(); } catch (x) { i.focus(); } } },
      v ? near(v, today) : ic(I.cal), h('input', { type: 'date', value: v || '', 'aria-label': name, onChange: (e) => put(e.target.value) }));
  }
  todos() {
    return Store.list('dash:no:').sort((a, b) => !!a.done - !!b.done || (a.done ? (b.fin || 0) - (a.fin || 0) : (a.d || '9999').localeCompare(b.d || '9999')) || (b.at || 0) - (a.at || 0));
  }
  flipTodo(n) { this.act(() => Store.put('dash:no:' + n.id, { ...strip(n), done: !n.done, fin: Date.now() })); }
  todoForm() {
    const s = this.state;
    return h('form.tdf', { onSubmit: (e) => this.addTodo(e) },
      h('div.inp', null, h('input', { 'aria-label': 'Ajouter une chose à faire', placeholder: 'Ajouter…', enterKeyHint: 'done', value: s.todo, onChange: (e) => this.setState({ todo: e.target.value }), onPaste: (e) => this.paste(e) }), this.dateBtn(s.todoD, (v) => this.setState({ todoD: v }), 'Pour quel jour ?')),
      h('button.rnd', { type: 'submit', 'aria-label': 'Ajouter' }, ic(I.plus)));
  }
  todoRow(n, full) {
    const url = linkIn(n.text);
    return h('div.tdr', { key: n.id, 'data-f': 'n' + n.id, className: n.done ? 'on' : '' },
      btn('.tck', () => this.flipTodo(n), { 'aria-pressed': !!n.done }, h('span.ck', null, n.done && ic(I.check)), h('span.tx', null, n.text)),
      url && h('a.lnk', { href: url, target: '_blank', rel: 'noopener', 'aria-label': 'Ouvrir le lien' }, ic(I.link)),
      !n.done && this.dateBtn(n.d, (v) => this.act(() => { const { d, ...r } = strip(n); Store.put('dash:no:' + n.id, v ? { ...r, d: v } : r); }), 'Date de ' + n.text),
      full && btn('.del', () => this.act(() => Store.del('dash:no:' + n.id), 'Tâche supprimée'), { 'aria-label': 'Supprimer ' + n.text }, ic(I.x)));
  }
  jour() {
    const s = this.state, now = s.now, today = keyOf(now), m = now.getHours() * 60 + now.getMinutes(), list = Ev.on(today).filter((e) => e.k !== 'todo'), td = this.todos(), left = td.filter((x) => !x.done).length;
    let nxt = null; if (!list.length) for (let i = 1; i < 60 && !nxt; i++) { const k = plus(today, i), e = Ev.on(k).filter((x) => x.k !== 'todo')[0]; if (e) nxt = e; }
    // Quand la liste est longue, on garde ce qui n'est pas encore passé.
    const up = list.filter((e) => e.a == null || e.a + e.d >= m), shown = list.length > 4 ? (up.length >= 4 ? up : list.slice(-4)).slice(0, 4) : list, day = Nut.day(today), pris = Store.get('dash:co:' + today) || {};
    const st = { out: 'Se connecter', idle: '', ok: '', offline: 'Hors ligne', err: 'Synchro en pause' }[Sync.state];
    return h(React.Fragment, null,
      h('header.hd', null, h('h1', null, now.getHours() >= 18 || now.getHours() < 5 ? 'Bonsoir Enzo' : 'Salut Enzo'), btn('.syn', () => this.openSheet(), { className: 'st-' + Sync.state, 'aria-label': st || 'Synchronisation et notifications' }, st || (Push.state() === 'off' && 'Notifs'), h('i')), h('span.clk', null, pad(now.getHours()) + ':' + pad(now.getMinutes()))),
      h('div.hm', null,
        h('section.pan.q1', null,
          btn('.qh', () => this.go('cal'), null, h('span.big', null, now.getDate()), h('span.qd', null, h('b', null, cap(fr(now, { weekday: 'long' }))), list.length ? list.length + (list.length > 1 ? ' choses prévues' : ' chose prévue') : 'Journée libre')),
          h('div.trs.scr', null, shown.map((e) => btn('.tr', () => (e.firm ? this.edit(e) : this.go('cal', { open: today })), { key: e.id, 'data-f': 'h' + e.id, className: e.a != null && e.a + e.d < m ? 'old' : '' }, h('span.ti', null, ic(I[e.k])), h('span.tn', null, e.title), h('span.th', null, e.a == null ? 'Journée' : hh(e.a)))),
            list.length > shown.length && h('p.more', null, 'et ' + (list.length - shown.length) + ' de plus dans l’agenda'),
            !list.length && h('p.none', null, nxt ? ['Prochain : ', h('b', { key: 1 }, nxt.title), ', ' + near(nxt.day, today).toLowerCase() + (nxt.a == null ? '' : ' à ' + hh(nxt.a))] : 'Rien de prévu pour l’instant.')),
          btn('.adb', () => { const a = Math.min(1320, Math.ceil((m + 1) / 60) * 60); this.go('cal', { open: today, f: { ...FREE, on: true, a: hm(a), b: hm(a + 60) } }); }, null, 'Ajouter')),
        h('nav.pan.q2', { 'aria-label': 'Raccourcis' }, LINKS.map((l) => h('a.rd', { key: l[0], href: l[1], target: '_blank', rel: 'noopener', 'aria-label': l[0], title: l[0] }, ic(l[2])))),
        h('section.pan.q3', null, btn('.q3b', () => this.go('prog', { pg: 'kcal' }), null, h('span.pt', null, Sync.sess() ? 'Mangé aujourd’hui' : 'Connecte-toi pour voir tes repas'), h('span.md', null, nf(Math.round(day.kcal)), h('span.un', null, 'kcal')),
          h('span.mcs', null, [['Protéines', nf(day.p), 'g'], ['Glucides', nf(day.c), 'g'], ['Lipides', nf(day.f), 'g'], ['Potassium', nf(day.k), 'mg'], ['Sel', nf(day.sel, 1), 'g']].map((x) => h('span.mc', { key: x[0] }, h('span', null, x[0]), h('b', null, x[1], h('small', null, ' ' + x[2])))))),
          h('div.cps', { role: 'group', 'aria-label': 'Compléments pris aujourd’hui' }, COMP.map(([k, name, d]) => btn('.cmp', () => this.act(() => Store.put('dash:co:' + today, { ...pris, [k]: pris[k] ? 0 : 1 })), { key: k, className: pris[k] ? 'on' : '', 'aria-pressed': !!pris[k] }, ic(pris[k] ? I.check : d), name)))),
        h('section.pan.q4', null, h('h2.pt', null, 'À faire', h('span', null, left || '')), this.todoForm(), h('div.tds.scr', null, td.map((n) => this.todoRow(n)), !td.length && h('p.none', null, 'Rien à faire. Ajoute ta première tâche.')))));
  }
  cal() {
    const s = this.state, set = (v) => this.setState(v), today = keyOf(s.now), T = s.now, m0 = new Date(T.getFullYear(), T.getMonth() + s.mo, 1), lead = (m0.getDay() + 6) % 7, len = new Date(m0.getFullYear(), m0.getMonth() + 1, 0).getDate();
    const cells = Array.from({ length: Math.ceil((lead + len) / 7) * 7 }, (_, i) => new Date(m0.getFullYear(), m0.getMonth(), 1 - lead + i)), next = [];
    for (let i = 0; i < 120 && next.length < 7; i++) { const k = plus(today, i); for (const e of Ev.on(k)) if (!e.done && !(e.rep && next.some((x) => x.id === e.id)) && !(i === 0 && e.a != null && e.a + e.d < T.getHours() * 60 + T.getMinutes())) next.push(e); }
    const room = cells.length > 35 ? 1 : 2;
    return h(React.Fragment, null,
      h('div.pan.mo', null,
        h('header.mh', null, h('div.mt', null, !s.mo && h('span.big', null, T.getDate()), h('h2', null, cap(fr(m0, { month: 'long' })), h('span', null, m0.getFullYear()))),
          h('div.nv', null, !!s.mo && btn('.td', () => set({ mo: 0 }), null, 'Aujourd’hui'), btn('.rb', () => set({ mo: s.mo - 1 }), { 'aria-label': 'Mois précédent' }, ic(I.back)), btn('.rb', () => set({ mo: s.mo + 1 }), { 'aria-label': 'Mois suivant' }, ic(I.next)))),
        h('div.wl', { 'aria-hidden': true }, ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'].map((d) => h('span', { key: d }, d))),
        h('div.mg', null, cells.map((d) => {
          const k = keyOf(d), ev = Ev.on(k), show = ev.length > room + 1 || (ev.length > room && room === 1) ? ev.slice(0, room) : ev.slice(0, room + 1), rest = ev.length - show.length;
          return btn('.dy', this.tap((e) => this.openDay(k, e)), { key: k, 'data-key': k, className: [d.getMonth() !== m0.getMonth() && 'out', k === today ? 'now' : k < today && 'past', s.drag && s.drag.over === k && 'over'].filter(Boolean).join(' '), 'aria-label': fr(d, { weekday: 'long', day: 'numeric', month: 'long' }) + (ev.length ? ', ' + ev.map((x) => x.title).join(', ') : ''),
            onPointerDown: (e) => { const n = e.target.closest('[data-o]'), o = n && ev.find((x) => x.id === n.dataset.o); if (o) this.grab(o, e, 'month'); } },
            h('span.nb', null, d.getDate()), h('span.evs', null, show.map((e) => h('span.ev', { key: e.id, 'data-o': e.id, className: (e.done ? 'dn ' : '') + (e.firm ? 'fix' : '') }, ic(I[e.k === 'todo' ? 'check' : e.k]), h('span', null, e.title))), rest > 0 && h('span.rest', null, '+' + rest)));
        }))),
      h('aside.pan.nx', null, h('h3', null, 'À venir'), h('div.nxs.scr', null, next.slice(0, 7).map((e) => btn('.ni', (x) => (e.firm ? this.edit(e) : this.openDay(e.day, x)), { key: e.id + e.day }, h('span.ti', null, ic(I[e.k === 'todo' ? 'check' : e.k])), h('span.nt', null, e.title), h('span.nw', null, near(e.day, today) + (e.a == null ? '' : ', ' + hh(e.a))))), !next.length && h('p.none', null, 'Rien de prévu. Touche un jour pour ajouter.'))),
      s.open && this.dayView(today));
  }
  dayView(today) {
    const s = this.state, set = (v) => this.setState(v), f = s.f, up = (v) => set({ f: { ...f, on: true, ...v } }), d = dateOf(s.open), all = Ev.on(s.open), flat = all.filter((e) => e.a == null), list = all.filter((e) => e.a != null);
    const H0 = Math.min(7, ...list.map((e) => Math.floor(e.a / 60))) * 60, H1 = Math.max(23, ...list.map((e) => Math.ceil((e.a + e.d) / 60))) * 60, N = (H1 - H0) / 60, pc = (m) => ((Math.max(H0, Math.min(H1, m)) - H0) / (H1 - H0)) * 100;
    // Deux choses en même temps se mettent côte à côte, seulement là où elles se touchent.
    const pos = {}; let grp = [], end = -1; const flush = () => { const ln = []; grp.forEach((e) => { let c = ln.findIndex((x) => x <= e.a); if (c < 0) c = ln.length; ln[c] = e.a + e.d; pos[e.id] = [c]; }); grp.forEach((e) => { pos[e.id][1] = ln.length; }); grp = []; };
    list.forEach((e) => { if (e.a >= end) { flush(); end = 0; } grp.push(e); end = Math.max(end, e.a + e.d); }); flush();
    const mon = plus(s.open, -((d.getDay() + 6) % 7)), go = (k) => { const x = dateOf(k); set({ open: k, mo: (x.getFullYear() - s.now.getFullYear()) * 12 + x.getMonth() - s.now.getMonth(), f: FREE }); }, nowM = s.now.getHours() * 60 + s.now.getMinutes(), isNow = s.open === today && nowM > H0 && nowM < H1;
    const g = s.drag, ser = f.src && f.src.rep, sum = all.length;
    return h('div.pan.dv', null,
      h('div.dl', { className: f.id != null ? 'tight' : '' },
        btn('.bk0', () => this.closeDay(), null, ic(I.back), cap(fr(d, { month: 'long' }))),
        h('div.dt', { className: f.on ? 'hid' : '' }, h('span.big', null, d.getDate()), h('div', null, h('h2', null, cap(fr(d, { weekday: 'long' }))), h('p', null, sum ? sum + (sum > 1 ? ' choses prévues' : ' chose prévue') : 'Journée libre'))),
        h('div.ws', { className: f.on && !g ? 'hid' : '' }, btn('.wa', () => go(plus(s.open, -7)), { 'aria-label': 'Semaine précédente' }, ic(I.back)), Array.from({ length: 7 }, (_, i) => { const k = plus(mon, i), x = dateOf(k); return btn('.wk', () => go(k), { key: i, 'data-key': k, className: [k === s.open && 'on', Ev.on(k).length && 'has', g && g.over === k && 'over'].filter(Boolean).join(' '), 'aria-label': fr(x, { weekday: 'long', day: 'numeric', month: 'long' }) }, h('span', null, 'LMMJVSD'[i]), h('b', null, x.getDate())); }), btn('.wa', () => go(plus(s.open, 7)), { 'aria-label': 'Semaine suivante' }, ic(I.next))),
        h('form.fm', { className: f.on ? 'show' : '', onSubmit: (e) => this.save(e) },
          h('h3', null, f.id != null ? 'Modifier' : 'Ajouter'),
          h('input', { 'aria-label': 'Quoi ?', placeholder: 'Quoi ? Ex. Dentiste', enterKeyHint: 'done', value: f.t, onChange: (e) => up({ t: e.target.value }) }),
          ser && h('div.seg.sm', { role: 'group', 'aria-label': 'Ce qui change' }, [['Ce jour seulement', true], ['Toute la série', false]].map((x) => btn('', () => up({ one: x[1] }), { key: x[0], className: f.one === x[1] ? 'on' : '', 'aria-pressed': f.one === x[1] }, x[0]))),
          f.id != null && h('label.fl', null, 'Le', h('input', { type: 'date', value: f.day, required: true, onChange: (e) => e.target.value && up({ day: e.target.value }) })),
          !f.all && h('div.tm', null, h('label.fl', null, 'De', h('input', { type: 'time', step: 300, value: f.a, onChange: (e) => { const a = mn(e.target.value), w = Math.max(15, mn(f.b) - mn(f.a)); up({ a: e.target.value, ...(e.target.value ? { b: hm(Math.min(1439, a + w)) } : {}) }); } })), h('label.fl', null, 'À', h('input', { type: 'time', step: 300, value: f.b, onChange: (e) => up({ b: e.target.value }) }))),
          h('div.tm', null, !(ser && f.one) && h('select', { 'aria-label': 'Répéter', value: f.r, onChange: (e) => up({ r: e.target.value }) }, REPS.map((x) => h('option', { key: x[0], value: x[0] }, x[1]))), btn('.alld', () => up({ all: !f.all }), { 'aria-pressed': f.all, className: f.all ? 'on' : '' }, 'Journée')),
          f.r && !(ser && f.one) && h('div.tm', null, h('label.fl', null, 'Jusqu’au', h('input', { type: 'date', value: f.u, min: s.open, onChange: (e) => up({ u: e.target.value }) }))),
          !f.all && h('select', { 'aria-label': 'Rappel en plus', value: f.al, onChange: (e) => up({ al: +e.target.value }) }, RAPS.map((x) => h('option', { key: x[0], value: x[0] }, x[1]))),
          h('div.kd', null, Object.keys(KINDS).map((k) => btn('', () => up({ k }), { key: k, className: f.k === k ? 'on' : '', 'aria-pressed': f.k === k }, ic(I[k]), KINDS[k]))),
          h('div.ac', null, h('button.ok', { type: 'submit' }, f.id != null ? 'Enregistrer' : 'Ajouter'), f.id != null && btn('.no', () => this.remove(), null, 'Supprimer'), btn('.no', () => set({ f: FREE }), { className: 'can' }, 'Annuler')))),
      h('div.rt', null,
        flat.length > 0 && h('div.ad', null, flat.map((e) => (e.note ? btn('.adi', this.tap(() => this.flipTodo(e.note)), { key: e.id, className: e.done ? 'dn' : '', onPointerDown: (x) => this.grab(e, x, 'day', H0, H1), 'aria-pressed': e.done }, h('span.ck', null, e.done && ic(I.check)), h('span', null, e.title)) : btn('.adi', this.tap(() => this.edit(e)), { key: e.id, onPointerDown: (x) => this.grab(e, x, 'day', H0, H1) }, ic(I[e.k]), h('span', null, e.title))))),
        h('div.tk', null,
          Array.from({ length: N }, (_, i) => { const t = H0 / 60 + i; return btn('.hr', this.tap(() => up({ id: null, src: null, day: '', one: true, all: false, t: f.id == null ? f.t : '', a: hm(t * 60), b: hm(Math.min(1439, t * 60 + 60)) })), { key: t, className: i % 2 ? 'odd' : '', style: { top: (i / N) * 100 + '%', height: 100 / N + '%' }, 'aria-label': 'Ajouter à ' + t + ' h' }, h('span', null, isNow && Math.abs(nowM - t * 60) < (f.on ? 50 : 28) ? '' : t + ' h')); }),
          h('div.lay', null,
            f.on && f.id == null && !f.all && h('div.gh', { style: { top: pc(mn(f.a)) + '%', height: Math.max(2.6, pc(mn(f.b)) - pc(mn(f.a))) + '%' } }, f.t || 'Nouveau'),
            list.map((e) => { const me = g && g.id === e.id, a = me ? g.a : e.a, p = pos[e.id]; return btn('.bk', this.tap(() => this.edit(e)), { key: e.id, className: [e.d < 40 ? 'xs' : e.d < 100 && 'sh', f.id === e.id && 'sel', me && 'lift'].filter(Boolean).join(' '), onPointerDown: (x) => this.grab(e, x, 'day', H0, H1), style: { top: pc(a) + '%', height: pc(a + e.d) - pc(a) + '%', left: (p[0] / p[1]) * 100 + '%', width: 100 / p[1] + '%' } }, ic(I[e.k]), h('b', null, e.title), h('span', null, hh(a) + ' à ' + hh((a + e.d) % 1440)), e.rep && ic(I.rep)); })),
          isNow && h('div.nl', { style: { top: pc(nowM) + '%' } }, h('span', null, hm(nowM))))),
      !f.on && btn('.plus', () => up({}), null, 'Ajouter'));
  }
  prog() {
    const s = this.state, set = (v) => this.setState(v), today = keyOf(s.now), D = Object.fromEntries(Object.keys(Nut.c.days).map((k) => [k, Nut.c.days[k].n ? Nut.day(k) : Nut.c.days[k]])), keys = Array.from({ length: s.len }, (_, i) => plus(today, i - s.len + 1)), kg = s.pg === 'kg', u = { kcal: 'kcal', p: 'g', kg: 'kg' }[s.pg];
    const v = keys.map((k) => (D[k] ? (kg ? D[k].kg : D[k].n ? D[k][s.pg] : 0) : 0)), has = v.filter(Boolean), past = v.map((x, i) => [x, keys[i]]).filter((x) => x[0] && x[1] !== today), dn = kg ? 1 : 0, f = (x) => nf(x, dn);
    const lo = kg && has.length ? Math.floor((Math.min(...has) - 0.4) * 2) / 2 : 0, hi = has.length ? (kg ? Math.ceil((Math.max(...has) + 0.4) * 2) / 2 : Math.ceil(Math.max(...has, s.pg === 'p' ? Nut.c.goal : 0) * 1.06 / (s.pg === 'p' ? 50 : 500)) * (s.pg === 'p' ? 50 : 500)) : 1, y = (x) => ((x - lo) / (hi - lo)) * 100;
    let at = s.at; if (at == null || at >= s.len || !v[at]) { at = v.length - 1; while (at > 0 && !v[at]) at--; }
    const lbl = (k) => near(k, today).replace(/^./, (c) => (gap(k, today) < 2 ? c.toLowerCase() : c)), day = (k) => (gap(k, today) === 1 ? 'hier' : 'le ' + fr(dateOf(k), { day: 'numeric', month: 'short' })), best = [...past].sort((a, b) => b[0] - a[0]), avg = past.length ? past.reduce((a, b) => a + b[0], 0) / past.length : 0, pts = v.map((x, i) => [x, i]).filter((x) => x[0]);
    const stats = !has.length ? [] : kg ? [[(has[has.length - 1] - has[0] >= 0 ? '+' : '−') + nf(Math.abs(has[has.length - 1] - has[0]), 1) + ' kg', 'sur la période'], [f(Math.min(...has)) + ' à ' + f(Math.max(...has)) + ' kg', 'du plus bas au plus haut'], [has.length, has.length > 1 ? 'pesées' : 'pesée']]
      : !past.length ? [] : [[f(avg) + ' ' + u, 'par jour en moyenne'], ...(s.pg === 'p' ? [[past.filter((x) => x[0] >= Nut.c.goal).length + ' / ' + past.length, 'jours à ' + Nut.c.goal + ' g ou plus']] : []), [f(best[0][0]) + ' ' + u, 'au plus haut, ' + day(best[0][1])], ...(s.pg === 'kcal' ? [[f(best[best.length - 1][0]) + ' kcal', 'au plus bas, ' + day(best[best.length - 1][1])]] : [])];
    return h('div.pan.cp', null,
      h('div.ctop', null, h('div.seg', { role: 'group', 'aria-label': 'Courbe' }, [['kcal', 'Calories'], ['p', 'Protéines'], ['kg', 'Poids']].map((x) => btn('', () => set({ pg: x[0], at: null }), { key: x[0], className: s.pg === x[0] ? 'on' : '', 'aria-pressed': s.pg === x[0] }, x[1]))),
        h('div.seg.len', { role: 'group', 'aria-label': 'Période' }, [7, 30].map((n) => btn('', () => set({ len: n, at: null }), { key: n, className: s.len === n ? 'on' : '', 'aria-pressed': s.len === n }, n + ' jours')))),
      h('div.ph', null, h('p.val', null, has.length ? f(v[at]) : '–', h('span.un', null, u)), h('p.wh', null, has.length ? (gap(keys[at], today) > 1 ? fr(dateOf(keys[at]), { weekday: 'long', day: 'numeric', month: 'long' }) : lbl(keys[at])) : '')),
      h('div.chart', { onPointerLeave: () => set({ at: null }) },
        has.length > 0 && [0.5, 1].map((q) => h('span.gl', { key: q, style: { bottom: q * 100 + '%' } }, h('i', null, f(lo + (hi - lo) * q)))),
        s.pg === 'p' && has.length > 0 && h('span.goal', { style: { bottom: y(Nut.c.goal) + '%' } }, h('i', null, 'Objectif ' + Nut.c.goal + ' g')),
        kg && pts.length > 1 && h('svg.ln', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': true }, h('path', { d: 'M' + pts.map(([x, i]) => ((i + 0.5) / s.len) * 100 + ' ' + (100 - y(x))).join('L'), vectorEffect: 'non-scaling-stroke' })),
        h('div.bars', null, v.map((x, i) => btn('.bar', () => set({ at: i }), { key: keys[i], className: (i === at && x ? 'on ' : '') + (kg ? 'pt' : ''), disabled: !x, onPointerEnter: () => x && set({ at: i }), 'aria-label': fr(dateOf(keys[i]), { day: 'numeric', month: 'long' }) + ' : ' + (x ? f(x) + ' ' + u : 'rien') }, x ? (kg ? h('b', { style: { bottom: y(x) + '%' } }) : h('i', { style: { height: y(x) + '%' } })) : null))),
        !has.length && h('p.none.mid', null, Sync.sess() ? (kg ? 'Aucune pesée sur cette période.' : 'Aucun repas sur cette période.') : 'Connecte-toi pour voir tes repas.')),
      h('div.axis', { 'aria-hidden': true, className: s.len === 7 ? 'wk7' : '' }, s.len === 7 ? keys.map((k) => h('span', { key: k }, fr(dateOf(k), { weekday: 'short' }).replace('.', ''))) : [h('span', { key: 1 }, fr(dateOf(keys[0]), { day: 'numeric', month: 'short' })), h('span', { key: 2 }, fr(dateOf(keys[15]), { day: 'numeric', month: 'short' })), h('span', { key: 3 }, 'aujourd’hui')]),
      h('div.stats', null, stats.map((x, i) => h('div', { key: i }, h('b', null, x[0]), h('span', null, x[1])))));
  }
  listes() {
    const s = this.state, set = (v) => this.setState(v), today = keyOf(s.now), td = this.todos(), buys = Store.list('dash:bu:').sort((a, b) => !!a.ok - !!b.ok || (a.at || 0) - (b.at || 0));
    const firms = Store.list('dash:fi:').map((x) => ({ ...x, e: stepOf(x, today) })).sort((a, b) => [2, 0, 1, 3, 4].indexOf(a.e) - [2, 0, 1, 3, 4].indexOf(b.e) || (reOf(a) || '').localeCompare(reOf(b) || '') || a.n.localeCompare(b.n)), list = firms.filter((x) => s.filt < 0 || x.e === s.filt || x.id === s.ed);
    const put = (x, v) => this.act(() => { const { e, ...r } = strip(x); Store.put('dash:fi:' + x.id, { ...r, ...v }); }), step = (x, n) => put(x, { s: n === 2 ? 1 : n, ...(n === 1 && !x.s ? { at: today, re: plus(today, RELANCE) } : {}), ...(n === 2 ? { at: x.s ? x.at : today, re: today } : {}), ...(n === 1 && x.e === 2 ? { re: plus(today, RELANCE) } : {}) });
    const D = (k) => fr(dateOf(k), { day: 'numeric', month: 'short' });
    return h(React.Fragment, null,
      h('div.seg.sub', { role: 'group', 'aria-label': 'Liste' }, [['stage', 'Stage'], ['todo', 'À faire'], ['buy', 'Achats']].map((x) => btn('', () => set({ sub: x[0] }), { key: x[0], className: s.sub === x[0] ? 'on' : '', 'aria-pressed': s.sub === x[0] }, x[1]))),
      h('div.ls', { className: 'at-' + s.sub },
        h('section.pan.l1', null, h('h2', null, 'Stage'),
          h('form.tdf', { onSubmit: (e) => { e.preventDefault(); const t = s.firm.trim(), id = newId(); if (t) this.act(() => Store.put('dash:fi:' + id, { n: t, s: 0, at: '' }), '', { firm: '', ed: id, filt: -1 }); } }, h('div.inp', null, h('input', { 'aria-label': 'Nom de l’entreprise', placeholder: 'Ajouter une entreprise…', enterKeyHint: 'done', value: s.firm, onChange: (e) => set({ firm: e.target.value }) })), h('button.rnd', { type: 'submit', 'aria-label': 'Ajouter' }, ic(I.plus))),
          firms.length > 0 && h('div.flt', null, [-1, 0, 1, 2, 3, 4].map((n) => { const c = n < 0 ? firms.length : firms.filter((x) => x.e === n).length; return (c > 0 || n === s.filt) && btn('', () => set({ filt: n, ed: null }), { key: n, className: s.filt === n ? 'on' : '', 'aria-pressed': s.filt === n }, n < 0 ? 'Toutes' : STEPS[n], h('b', null, c)); })),
          h('div.fis.scr', null, list.map((x) => {
            const op = s.ed === x.id, re = reOf(x);
            return h('div.fi.box', { key: x.id, 'data-f': 'f' + x.id, className: 's' + x.e + (op ? ' open' : '') },
              btn('.fih', () => set({ ed: op ? null : x.id }), { 'aria-expanded': op }, h('span.fn', null, x.n), h('span.fs', null, STEPS[x.e]), h('span.fd', null, x.s ? (x.at ? 'Envoyée le ' + D(x.at) : '') : 'Pas encore envoyée'), h('span.fr', null, x.e === 2 ? (re < today ? 'Relance prévue le ' + D(re) : 'À relancer aujourd’hui') : x.s === 1 && re ? 'Relance le ' + D(re) : '')),
              op && h('div.fie', null,
                h('div.flt', { role: 'group', 'aria-label': 'Étape' }, STEPS.map((n, i) => btn('', () => step(x, i), { key: n, className: x.e === i ? 'on' : '', 'aria-pressed': x.e === i }, n))),
                x.e === 2 && btn('.ok', () => put(x, { re: plus(today, RELANCE) }), null, 'C’est relancé, me le rappeler dans ' + RELANCE + ' jours'),
                h('div.tm', null, h('label.fl', null, 'Envoyée le', h('input', { type: 'date', value: x.s ? x.at || '' : '', onChange: (e) => put(x, { at: e.target.value, ...(e.target.value && !x.s ? { s: 1 } : {}), ...(e.target.value ? { re: plus(e.target.value, RELANCE) } : {}) }) })), h('label.fl', null, 'Relancer le', h('input', { type: 'date', value: x.s === 1 ? re : '', disabled: x.s !== 1, onChange: (e) => put(x, { re: e.target.value }) }))),
                h('input', { 'aria-label': 'Note sur ' + x.n, placeholder: 'Contact, lien de l’offre, poste…', defaultValue: x.w || '', key: x.id + (x.w || ''), onBlur: (e) => { if (e.target.value !== (x.w || '')) put(x, { w: e.target.value }); }, onKeyDown: (e) => { if (e.key === 'Enter') e.target.blur(); } }),
                h('div.ac', null, linkIn(x.w || '') && h('a.no', { href: linkIn(x.w), target: '_blank', rel: 'noopener' }, 'Ouvrir le lien'), btn('.no', () => this.act(() => Store.del('dash:fi:' + x.id), x.n + ' supprimée', { ed: null }), null, 'Supprimer'), btn('.no', () => set({ ed: null }), null, 'Fermer'))));
          }), !firms.length && h('p.none', null, 'Ajoute les entreprises où tu postules. Tu verras la date d’envoi, et la relance se mettra toute seule dans l’agenda ' + RELANCE + ' jours après.'))),
        h('section.pan.l2', null, h('h2', null, 'À faire', td.some((n) => n.done) && btn('.clr', () => this.act(() => td.filter((n) => n.done).forEach((n) => Store.del('dash:no:' + n.id)), 'Tâches faites effacées'), null, 'Effacer les faites')), this.todoForm(), h('div.tds.scr', null, td.map((n) => this.todoRow(n, true)), !td.length && h('p.none', null, 'Rien à faire. Mets une date à une tâche et elle apparaît aussi dans l’agenda.'))),
        h('section.pan.l3', null, h('h2', null, 'Achats', buys.some((b) => b.ok) && btn('.clr', () => this.act(() => buys.filter((b) => b.ok).forEach((b) => Store.del('dash:bu:' + b.id)), 'Achats commandés effacés'), null, 'Effacer les commandés')),
          h('form.tdf', { onSubmit: (e) => { e.preventDefault(); const t = s.buy.trim(); if (t) this.act(() => Store.put('dash:bu:' + newId(), { name: t, at: Date.now() }), '', { buy: '' }); } }, h('div.inp', null, h('input', { 'aria-label': 'Ajouter un achat', placeholder: 'Ajouter…', enterKeyHint: 'done', value: s.buy, onChange: (e) => set({ buy: e.target.value }) })), h('button.rnd', { type: 'submit', 'aria-label': 'Ajouter' }, ic(I.plus))),
          h('div.tds.scr', null, buys.map((b) => h('div.tdr', { key: b.id, 'data-f': 'b' + b.id, className: b.ok ? 'on' : '' }, btn('.tck', () => this.act(() => Store.put('dash:bu:' + b.id, { ...strip(b), ok: !b.ok, at: Date.now() })), { 'aria-pressed': !!b.ok }, h('span.ck', null, b.ok && ic(I.check)), h('span.tx', null, b.name)), b.ok && h('span.cm', null, 'Commandé'), btn('.del', () => this.act(() => Store.del('dash:bu:' + b.id), 'Achat supprimé'), { 'aria-label': 'Supprimer ' + b.name }, ic(I.x)))), !buys.length && h('p.none', null, 'Rien à acheter.')))));
  }
  openSheet() { const n = disk('ntsync:sess'); this.setState((s) => ({ sheet: true, msg: '', email: s.email || (n && n.email) || '' })); }
  // Lance une action des notifications et dit ce qui s'est passé.
  async push(f, wait, done) {
    this.setState({ msg: wait });
    try { const ok = await f(); this.setState({ msg: ok === false ? 'Tu n’as pas donné l’autorisation.' : done }); } catch (x) { this.setState({ msg: navigator.onLine ? 'Pas possible : ' + x.message : 'Pas de réseau, réessaie dans un instant.' }); }
  }
  notif() {
    const st = Push.state(), p = Push.set(), put = (v) => { Store.put('dash:nf', { ...Push.set(), ...v }); this.setState((s) => ({ rev: s.rev + 1 })); };
    return h('div.nf', null, h('h3', null, 'Notifications'),
      st === 'on' ? [
        h('div.nfr', { key: 'r' },
          h('label', null, 'Avant un événement', h('select', { value: p.lead, onChange: (e) => put({ lead: +e.target.value }) }, [[10, '10 min avant'], [30, '30 min avant'], [60, '1 h avant'], [120, '2 h avant']].map(([v, t]) => h('option', { key: v, value: v }, t)))),
          h('label', null, 'Récap du matin', h('input', { type: 'time', value: p.am, onChange: (e) => { if (e.target.value) put({ am: e.target.value }); } }))),
        h('div.ac', { key: 'a' }, btn('.no', () => this.push(() => Push.test(), 'Envoi…', 'C’est envoyé, elle arrive dans quelques secondes.'), null, 'Tester'), btn('.no', () => this.push(() => Push.off(), 'Un instant…', 'Notifications coupées sur cet appareil.'), null, 'Désactiver'))
      ] : h('p', null, { off: 'Un récap le matin et un rappel avant chaque événement, même quand l’app est fermée. À activer sur chaque appareil.', non: 'Elles sont bloquées pour cette app. Autorise-les dans les réglages de ' + (Push.ios ? 'l’iPhone, partie Notifications' : 'ton navigateur') + ', puis rouvre l’app.', icone: 'Sur iPhone, ouvre l’app depuis son icône sur l’écran d’accueil pour pouvoir les activer.', pas: 'Ce navigateur ne permet pas d’en recevoir.' }[st]),
      st === 'off' && btn('.ok', () => this.push(() => Push.on(), 'Un instant…', 'C’est activé. Une première notification arrive.'), null, 'Activer les notifications'));
  }
  sheet() {
    const s = this.state, se = Sync.sess(), last = disk('dashapp:last'), off = () => this.setState({ sheet: false });
    return h('div.ov', { onClick: (e) => { if (e.target === e.currentTarget) off(); } }, h('div.sht', { role: 'dialog', 'aria-modal': true, 'aria-label': 'Synchronisation' },
      h('h2', null, se ? 'Tu es connecté' : 'Connecte cet appareil'),
      h('p', null, se ? se.email + (last ? '. Dernière synchro ' + near(keyOf(new Date(last)), keyOf(s.now)).toLowerCase() + ' à ' + new Date(last).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) + '.' : '') : 'Utilise le compte de Suivi nutrition. À faire une seule fois par appareil, ensuite il reste connecté.'),
      !se && h('form', { onSubmit: (e) => this.login(e) }, h('label', null, 'E-mail', h('input', { type: 'email', name: 'email', autoComplete: 'username', required: true, defaultValue: s.email || (disk('ntsync:sess') || {}).email || '' })), h('label', null, 'Mot de passe', h('input', { type: 'password', name: 'password', autoComplete: 'current-password', required: true })), h('button.ok', { type: 'submit' }, 'Se connecter')),
      se && this.notif(),
      h('p.msg', { role: 'status' }, s.msg),
      h('div.ac', null, se && btn('.no', async () => { this.setState({ msg: 'Synchro…' }); await Sync.run(); this.setState({ msg: Sync.state === 'ok' ? 'À jour.' : 'Pas possible : ' + Sync.err }); }, null, 'Synchroniser'), se && btn('.no', async () => { await Push.off().catch(() => {}); disk('dashapp:sess', null); disk('dashapp:seen', null); Nut.clear(); Live.close(); Sync.set('out'); this.setState({ msg: 'Déconnecté. Tes listes restent sur cet appareil.' }); }, null, 'Se déconnecter'), btn('.no', off, null, se ? 'Fermer' : 'Plus tard'))));
  }
}
ReactDOM.createRoot(document.getElementById('app')).render(React.createElement(Dash));
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').then((r) => document.addEventListener('visibilitychange', () => { if (!document.hidden) r.update().catch(() => {}); })).catch(() => {}));
