'use strict';
/* ---------- Petit moteur d'affichage : lit le modèle #tpl de index.html ---------- */
const TPL = document.getElementById('tpl').content;
const ATTR = { onclick: 'onClick', onchange: 'onChange', onkeydown: 'onKeyDown', onsubmit: 'onSubmit', onpaste: 'onPaste', class: 'className', autocomplete: 'autoComplete', enterkeyhint: 'enterKeyHint', 'stroke-width': 'strokeWidth', 'stroke-linecap': 'strokeLinecap', 'stroke-linejoin': 'strokeLinejoin' };
const look = (sc, p) => p.trim().split('.').reduce((a, k) => (a == null ? a : a[k]), sc);
const val = (sc, t) => {
  if (t.indexOf('{{') < 0) return t;
  const m = t.match(/^\{\{([^}]*)\}\}$/);
  return m ? look(sc, m[1]) : t.replace(/\{\{([^}]*)\}\}/g, (_, p) => look(sc, p) ?? '');
};
const css = (t) => {
  const o = {};
  t.split(/;\s*/).forEach((d) => { const i = d.indexOf(':'); if (i > 0) o[d.slice(0, i).trim().replace(/-(\w)/g, (_, c) => c.toUpperCase())] = d.slice(i + 1).trim(); });
  return o;
};
const kids = (n, sc) => [...n.childNodes].map((c, i) => draw(c, sc, i)).filter((x) => x != null);
function draw(n, sc, key) {
  if (n.nodeType === 3) return /\S/.test(n.data) ? String(val(sc, n.data) ?? '') : null;
  if (n.nodeType !== 1) return null;
  const E = React.createElement, F = React.Fragment;
  if (n.localName === 'sc-for') {
    const as = n.getAttribute('as');
    return E(F, { key }, (val(sc, n.getAttribute('list')) || []).map((x, i) => E(F, { key: x.id ?? x.key ?? i }, ...kids(n, { ...sc, [as]: x, $index: i }))));
  }
  if (n.localName === 'sc-if') return val(sc, n.getAttribute('value')) ? E(F, { key }, ...kids(n, sc)) : null;
  const p = { key };
  for (const a of n.attributes) { const k = ATTR[a.name] || a.name, v = val(sc, a.value); p[k] = k === 'style' ? css(v) : k === 'required' ? true : v; }
  return E(n.localName, p, ...kids(n, sc));
}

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
  put(k, v) { this.m[k] = { v, t: Date.now(), d: 1 }; this.save(); Sync.soon(900); },
  del(k) { this.put(k, { del: 1 }); }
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
      disk('dashapp:last', Date.now());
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
    setInterval(() => { if (!document.hidden) go(); }, 20000);
    go();
  }
};

/* ---------- Réglages d'affichage ---------- */
const INK = '#14120c';
const KINDS = { sport: ['Sport', '#ffd23f'], cours: ['Cours', '#8fbcff'], important: ['Important', '#ff9276'], perso: ['Perso', '#8ee6ab'] };
const kindOf = (k) => KINDS[k] || KINDS.perso;
const SPORTS = {
  Push: { c: '#ffd23f', x: ['Développé incliné Smith', 'Military press', 'Développé couché', 'Extension triceps barre EZ', 'Élévations latérales', 'Extension triceps au-dessus de la tête'] },
  Pull: { c: '#ffab5e', x: ['Rowing machine', 'Curl barre EZ poulie', 'Tirage vertical', 'Spider curl', 'Pull over', 'Crunch abdos'] },
  Legs: { c: '#c9ef6b', x: [] }
};
const NAMES = Object.keys(SPORTS);
const SKIES = [
  { hello: 'Bonjour', bg: '#ffc49b', fg: INK, orb: '#fff0b8', x: '62%', y: '34%', far: '#ffe3cf', near: '#ffffff', stars: 0, moon: '0px', shade: '#ffffff' },
  { hello: 'Salut', bg: '#7fcbff', fg: INK, orb: '#ffd23f', x: '76%', y: '9%', far: '#c4e7ff', near: '#ffffff', stars: 0, moon: '0px', shade: '#ffffff' },
  { hello: 'Bonsoir', bg: '#ff8a66', fg: INK, orb: '#ffe08a', x: '86%', y: '38%', far: '#c8637a', near: '#f7d5da', stars: 0.3, moon: '0px', shade: '#ffffff' },
  { hello: 'Bonsoir', bg: '#1b2150', fg: '#ffffff', orb: '#f3efd9', x: '70%', y: '12%', far: '#2f3878', near: '#5b67b5', stars: 1, moon: '-22px', shade: '#c4c0a6' }
];
const STEPS = ['À envoyer', 'Envoyées', 'À relancer', 'Réponses'];
const LINKS = [
  ['Muscu', 'https://enzolme.github.io/muscu/', '#ffd23f', 'M3 9v6M6 6v12M18 6v12M21 9v6M6 12h12'],
  ['Nutrition', 'https://enzolme.github.io/nutrition/', '#8ee6ab', 'M12 7c-3-2-7 0-7 5s3 9 5 9c1 0 1-.5 2-.5s1 .5 2 .5c2 0 5-4 5-9s-4-7-7-5zM12 7c0-2 1-4 3-4'],
  ['Moodle', 'https://moodle.unistra.fr', '#ffab5e', 'M2 9l10-5 10 5-10 5zM6 11v5c3 3 9 3 12 0v-5'],
  ['Partage', 'https://partage.unistra.fr', '#8fbcff', 'M3 10l9-6 9 6v10H3zM3 10l9 6 9-6'],
  ['Gmail', 'https://mail.google.com', '#ff9276', 'M3 6h18v12H3zM3 7l9 7 9-7'],
  ['LinkedIn', 'https://www.linkedin.com', '#7fcbff', 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20c0-4 3-6 6-6s6 2 6 6M16 5a3 3 0 0 1 0 6M18 14c2 1 3 3 3 6'],
  ['GitHub', 'https://github.com/enzolme', '#b9a0ff', 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16'],
  ['YouTube', 'https://www.youtube.com', '#ff9db5', 'M4 5h16v14H4zM10 9l5 3-5 3z']
];
const SPRING = 'cubic-bezier(.3,1.28,.4,1)';
const RELANCE = 10;
const pad = (n) => String(n).padStart(2, '0');
const keyOf = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const dateOf = (k) => { const p = k.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); };
const gap = (a, b) => Math.round((dateOf(b) - dateOf(a)) / 864e5);
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const fr = (d, o) => d.toLocaleDateString('fr-FR', o);
const digits = (n) => String(n).split('').map((c) => ({ w: c === '1' ? '.44em' : '.64em', y: 'translateY(-' + c + 'em)' }));
const linkIn = (t) => { const m = t.match(/https?:\/\/\S+/); return m ? m[0] : ''; };

class Dash extends React.Component {
  constructor(p) {
    super(p);
    const d = new Date();
    this.anims = [];
    this.root = (el) => { this.el = el; };
    this.state = { rev: 0, sky: this.phase(), clock: this.time(), month: d.getFullYear() * 12 + d.getMonth(), day: null, open: null, sport: null, edit: false, count: 0, kind: 'perso', noteText: '', evText: '', evTime: '', exoText: '', firmText: '', buyText: '', sheet: false, email: '', msg: '' };
  }
  phase() { const h = new Date().getHours(); return h < 6 || h >= 21 ? 3 : h < 11 ? 0 : h < 17 ? 1 : 2; }
  time() { const d = new Date(); return pad(d.getHours()) + ' h ' + pad(d.getMinutes()); }
  calm() { return matchMedia('(prefers-reduced-motion: reduce)').matches; }
  componentDidMount() {
    this.timer = setInterval(() => {
      const clock = this.time();
      if (clock !== this.state.clock) this.setState({ clock, ...(clock.endsWith('00') ? { sky: this.phase() } : {}) });
    }, 5000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.setState({ clock: this.time(), sky: this.phase() }); });
    Sync.onchange = () => this.setState((s) => ({ rev: s.rev + 1 }));
    Store.heard.push((take) => this.change(take, ['notes', 'stage', 'buy']));
    if (!this.calm()) this.el.querySelectorAll('[data-tile]').forEach((t, i) =>
      t.animate([{ transform: 'translateY(50px) scale(.95)' }, { transform: 'none' }], { duration: 750, delay: i * 60, easing: SPRING, fill: 'backwards' }));
    Sync.start();
  }
  /* Mesure avant, change l'état, puis fait glisser chaque bloc de son ancienne forme à la nouvelle. */
  morph(update, opt = {}) {
    if (this.el && !this.calm()) {
      const snap = { tiles: {}, flips: {}, inner: opt.inner || [], from: opt.from, show: opt.show };
      this.el.querySelectorAll('[data-tile]').forEach((t) => { snap.tiles[t.dataset.tile] = { r: t.querySelector('[data-bg]').getBoundingClientRect(), open: t.dataset.open }; });
      this.el.querySelectorAll('[data-flip]').forEach((f) => { snap.flips[f.dataset.flip] = f.getBoundingClientRect(); });
      this.pending = snap;
    }
    this.setState(update);
  }
  change(edit, inner, more, opt) {
    this.morph((s) => ({ rev: s.rev + 1, ...more }), { inner, ...opt });
    edit();
  }
  run(el, frames, o) { const a = el.animate(frames, { duration: 650, easing: SPRING, fill: 'backwards', ...o }); this.anims.push(a); return a; }
  late(box) { box.querySelectorAll('[data-late]').forEach((x, i) => this.run(x, [{ opacity: 0, transform: 'translateY(22px)' }, { opacity: 1, transform: 'none' }], { delay: 170 + i * 45, duration: 480 })); }
  componentDidUpdate() {
    const p = this.pending, el = this.el;
    this.pending = null;
    if (!p || !el) return;
    if (p.cell) {
      const panel = el.querySelector('[data-day]');
      if (!panel) return;
      const b = panel.getBoundingClientRect(), num = panel.querySelector('[data-bignum]'), nb = num.getBoundingClientRect(), c = p.cell;
      this.run(panel, [
        { left: c.left - b.left + 'px', top: c.top - b.top + 'px', width: c.width + 'px', height: c.height + 'px', overflow: 'hidden' },
        { left: '0px', top: '0px', width: b.width + 'px', height: b.height + 'px', overflow: 'hidden' }], { duration: 620 });
      this.run(num, [{ transform: 'translate(' + (9 - (nb.left - b.left)) + 'px,' + (9 - (nb.top - b.top)) + 'px) scale(' + p.num.height / nb.height + ')' }, { transform: 'none' }], { duration: 620 });
      this.late(panel);
      return;
    }
    if (p.slide) {
      el.querySelectorAll('.cell').forEach((c, i) => this.run(c, [{ opacity: 0, transform: 'translateX(' + p.slide * 60 + 'px) scale(.85)' }, { opacity: 1, transform: 'none' }], { delay: (i % 7) * 22 + Math.floor(i / 7) * 28, duration: 480 }));
      return;
    }
    if (p.sheet) {
      const s = el.querySelector('[data-sheet]');
      if (s) this.run(s, [{ opacity: 0, transform: 'translateY(60px) scale(.9)' }, { opacity: 1, transform: 'none' }], { duration: 420 });
      return;
    }
    this.anims.forEach((a) => a.cancel());
    this.anims = [];
    const jobs = [];
    el.querySelectorAll('[data-tile]').forEach((t) => {
      const id = t.dataset.tile, was = p.tiles[id];
      if (!was) return;
      const bg = t.querySelector('[data-bg]'), n = bg.getBoundingClientRect(), o = was.r;
      const dx = o.left - n.left, dy = o.top - n.top, changed = was.open !== t.dataset.open;
      if (Math.abs(dx) + Math.abs(dy) + Math.abs(o.width - n.width) + Math.abs(o.height - n.height) > 1) jobs.push(() => this.run(bg, [
        { left: dx + 'px', top: dy + 'px', width: o.width + 'px', height: o.height + 'px' }, { left: '0px', top: '0px', width: n.width + 'px', height: n.height + 'px' }]));
      if (changed || p.inner.includes(id)) {
        t.querySelectorAll('[data-flip]').forEach((f) => {
          const r = f.getBoundingClientRect(), from = p.flips[f.dataset.flip] || (p.from && p.from.id === f.dataset.flip ? p.from.r : null);
          if (!from) { jobs.push(() => this.run(f, [{ opacity: 0, transform: 'scale(.6)' }, { opacity: 1, transform: 'none' }], { duration: 480 })); return; }
          const x = from.left - r.left, y = from.top - r.top;
          if (Math.abs(x) + Math.abs(y) < 1) return;
          const sc = f.dataset.scale ? ' scale(' + from.width / r.width + ',' + from.height / r.height + ')' : '';
          jobs.push(() => this.run(f, [{ transformOrigin: '0 0', transform: 'translate(' + x + 'px,' + y + 'px)' + sc }, { transformOrigin: '0 0', transform: 'none' }]));
        });
        if (changed) jobs.push(() => this.late(t));
      } else if (Math.abs(dx) + Math.abs(dy) > 1) {
        jobs.push(() => this.run(t.querySelector('[data-body]'), [{ transform: 'translate(' + dx + 'px,' + dy + 'px)' }, { transform: 'none' }]));
      }
    });
    jobs.forEach((j) => j());
    if (p.show) { const t = el.querySelector('[data-tile="' + p.show + '"]'); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
  }
  openDay(key) {
    const c = this.el.querySelector('[data-key="' + key + '"]');
    if (c && !this.calm()) this.pending = { cell: c.getBoundingClientRect(), num: c.querySelector('[data-num]').getBoundingClientRect() };
    this.setState({ day: key, evText: '', evTime: '' });
  }
  closeDay() {
    const panel = this.el.querySelector('[data-day]'), c = this.el.querySelector('[data-key="' + this.state.day + '"]');
    if (this.closing) return;
    if (!panel || this.calm()) { this.setState({ day: null }); return; }
    this.closing = true;
    const b = panel.getBoundingClientRect(), r = c ? c.getBoundingClientRect() : { left: b.left + b.width / 2, top: b.top + b.height / 2, width: 0, height: 0 };
    panel.querySelector('[data-dayin]').animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: 'forwards' });
    const a = panel.animate([
      { left: '0px', top: '0px', width: b.width + 'px', height: b.height + 'px', overflow: 'hidden' },
      { left: r.left - b.left + 'px', top: r.top - b.top + 'px', width: r.width + 'px', height: r.height + 'px', overflow: 'hidden' }], { duration: 380, easing: 'cubic-bezier(.5,0,.2,1)', fill: 'forwards' });
    a.onfinish = () => { this.closing = false; this.morph({ day: null }); };
  }
  /* Lignes « DASH|… » préparées par Claude, à coller dans le champ du haut. */
  paste(text) {
    const rows = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('DASH|')).map((l) => l.split('|').map((x) => x.trim()));
    if (!rows.length) return false;
    this.change(() => rows.forEach(([, what, ...a]) => {
      if (what === 'event' && /^\d{4}-\d\d-\d\d$/.test(a[0])) Store.put('dash:ev:' + newId(), { d: a[0], t: a[1] || '', k: KINDS[a[2]] ? a[2] : 'perso', title: a.slice(3).join('|') || 'Sans titre' });
      else if (what === 'note' && a[0]) Store.put('dash:no:' + newId(), { text: a.join('|'), at: Date.now() });
      else if (what === 'achat' && a[0]) Store.put('dash:bu:' + newId(), { name: a[0], at: Date.now() });
      else if (what === 'stage' && a[0]) Store.put('dash:fi:' + newId(), { n: a[0], s: Math.min(3, +a[1] || 0), at: a[2] || keyOf(new Date()) });
      else if (what === 'exo' && SPORTS[a[0]] && a[1]) { const all = this.exos(); Store.put('dash:ex', { ...all, [a[0]]: [...all[a[0]], a[1]] }); }
    }), ['notes', 'stage', 'buy']);
    return true;
  }
  // Séances envoyées par le Carnet de muscu : { d, ty, n, ex: [[nom, 1 si fait]], min }
  carnet() { return Store.list('dash:mu:').filter((x) => x.d); }
  exos() { const e = Store.get('dash:muplan') || Store.get('dash:ex') || {}; return Object.fromEntries(NAMES.map((n) => [n, e[n] || SPORTS[n].x])); }
  autoSport(today) {
    const past = [...Store.list('dash:se:').filter((x) => x.last && Object.values(x.done).some((d) => d.length)).map((x) => [x.id, x.last]), ...this.carnet().map((x) => [x.d, cap(x.ty)])]
      .filter((x) => NAMES.includes(x[1]) && x[0] <= today).sort((a, b) => (a[0] < b[0] ? 1 : -1))[0];
    return !past ? 'Push' : past[0] === today ? past[1] : NAMES[(NAMES.indexOf(past[1]) + 1) % 3];
  }
  async login(e) {
    e.preventDefault();
    const f = e.target, email = f.elements.email.value.trim(), pw = f.elements.password.value;
    this.setState({ msg: 'Connexion…' });
    try {
      Sync.keep(await Sync.auth('token?grant_type=password', { email, password: pw }));
      f.reset(); disk('dashapp:seen', null);
      await Sync.run();
      this.setState({ msg: Sync.state === 'ok' ? 'C’est bon, cet appareil reste connecté.' : 'Connecté, mais la synchro a échoué : ' + Sync.err });
    } catch (x) {
      this.setState({ msg: /invalid login/i.test(x.message) ? 'E-mail ou mot de passe incorrect.' : navigator.onLine ? x.message : 'Pas de réseau, réessaie dans un instant.' });
    }
  }
  render() { return kids(TPL, this.vals()); }
  vals() {
    const s = this.state, set = (v) => this.setState(v), now = new Date(), today = keyOf(now);
    const typing = (k) => (e) => set({ [k]: e.target.value });
    const all = Store.list('dash:ev:'), gym = this.carnet(), linked = !!Store.get('dash:muplan');
    const on = (key) => all.filter((e) => e.d === key).sort((a, b) => (a.t || '').localeCompare(b.t || '')).map((e) => ({
      ...e, color: kindOf(e.k)[1], when: e.t || 'Journée', rm: 'Retirer ' + e.title, remove: () => this.change(() => Store.del('dash:ev:' + e.id))
    })).concat(gym.filter((x) => x.d === key).map((x) => ({ id: x.id, k: 'sport', title: x.n, color: kindOf('sport')[1], when: x.min ? x.min + ' min' : x.ex.length ? x.ex.filter((y) => y[1]).length + ' / ' + x.ex.length + ' exos' : 'Fait' })));
    const first = new Date(Math.floor(s.month / 12), s.month % 12, 1), lead = (first.getDay() + 6) % 7;
    const total = Math.ceil((lead + new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()) / 7) * 7, days = [];
    for (let i = 0; i < total; i++) {
      const dt = new Date(first.getFullYear(), first.getMonth(), 1 - lead + i), key = keyOf(dt), evs = on(key), is = key === today, out = dt.getMonth() !== first.getMonth();
      days.push({
        key, day: dt.getDate(), shown: evs.slice(0, 2), more: Math.max(0, evs.length - 2), bg: is ? '#ffffff' : out ? '#121214' : '#26262c', fg: is ? INK : out ? '#a9a9b2' : '#ffffff',
        label: fr(dt, { weekday: 'long', day: 'numeric', month: 'long' }) + (is ? ', aujourd’hui' : '') + ', ' + evs.length + ' événement' + (evs.length > 1 ? 's' : ''), pick: () => this.openDay(key)
      });
    }
    const goMonth = (n) => () => { if (!this.calm()) this.pending = { slide: n }; set({ month: s.month + n, day: null }); };
    const dk = s.day || today, dd = dateOf(dk), dEvents = on(dk);
    const step = (n) => () => { const x = dateOf(dk); x.setDate(x.getDate() + n); set({ day: keyOf(x), month: x.getFullYear() * 12 + x.getMonth() }); };
    const day = {
      week: dk === today ? 'Aujourd’hui' : cap(fr(dd, { weekday: 'long' })), month: fr(dd, { month: 'long', year: 'numeric' }), digits: digits(dd.getDate()),
      color: dEvents.length ? (dEvents.find((e) => e.k === 'important') || dEvents[0]).color : '#dcdce1', events: dEvents, empty: !dEvents.length, prev: step(-1), next: step(1), close: () => this.closeDay()
    };
    const addNote = () => {
      const t = this.state.noteText.trim();
      if (!t) return;
      const id = newId(), r = this.el.querySelector('[data-input]').getBoundingClientRect();
      this.change(() => Store.put('dash:no:' + id, { text: t, at: Date.now() }), ['notes'], { noteText: '' }, { from: { id: 'n' + id, r } });
    };
    const addEv = () => {
      const t = this.state.evText.trim();
      if (t) this.change(() => Store.put('dash:ev:' + newId(), { d: dk, t: this.state.evTime, title: t, k: this.state.kind }), [], { evText: '', evTime: '' });
    };
    const o = s.open;
    const tile = (id, col, order, name) => ({
      col: 'span ' + col, order, open: o === id ? '1' : '0', isOpen: o === id, z: o === id ? 3 : 1,
      cls: 'tile' + (o === id || (id === 'sport' && !o) || (id === 'buy' && o === 'sport') ? ' wide' : ''), rot: o === id ? 'rotate(135deg)' : 'rotate(0deg)', label: (o === id ? 'Réduire ' : 'Agrandir ') + name,
      toggle: () => this.morph({ open: o === id ? null : id, edit: false }, { show: id })
    });
    const L = {
      sport: tile('sport', o === 'sport' ? 12 : 4, o === 'sport' ? -1 : 0, 'le sport'),
      notes: tile('notes', o === 'notes' ? 12 : o === 'stage' ? 6 : 4, o === 'stage' ? 4 : 2, 'la boîte à tout'),
      stage: tile('stage', o === 'stage' ? 12 : o ? 6 : 4, 3, 'le stage'),
      buy: tile('buy', o ? 6 : 4, 5, 'les achats')
    };
    const nOpen = o === 'notes', sOpen = o === 'stage';
    Object.assign(L.notes, { grid: nOpen ? 'repeat(auto-fill, minmax(min(100%, 210px), 1fr))' : 'minmax(0, 1fr)', gap: nOpen ? '12px' : '6px', align: nOpen ? 'flex-start' : 'center', cardH: nOpen ? '150px' : '50px', pad: nOpen ? '18px' : '8px 14px', fs: nOpen ? '19px' : '15px' });
    Object.assign(L.stage, { grid: sOpen ? 'repeat(auto-fit, minmax(150px, 1fr))' : 'repeat(4, minmax(0, 1fr))', pad: sOpen ? '12px' : '7px 10px', rad: sOpen ? '15px' : '9px', fs: sOpen ? '16px' : '13px', wrap: sOpen ? 'normal' : 'nowrap' });

    const sName = s.sport || this.autoSport(today), list = this.exos()[sName], se = Store.get('dash:se:' + today) || { done: {} };
    const auto = gym.filter((x) => x.d === today && cap(x.ty) === sName).flatMap((x) => x.ex.filter((y) => y[1]).map((y) => y[0]));
    const done = list.filter((x) => auto.includes(x) || (se.done[sName] || []).includes(x));
    const setExos = (v) => { Store.put('dash:ex', { ...this.exos(), [sName]: v }); };
    const plates = Array.from({ length: 8 }, (_, i) => ({ m: i < done.length ? '1px' : '0px', w: i < done.length ? '13px' : '0px', h: i < done.length ? 94 - i * 7 + 'px' : '10px' }));
    const edit = !linked && (s.edit || !list.length);

    const soon = all.filter((e) => e.k === 'important' && e.d >= today).sort((a, b) => (a.d + a.t < b.d + b.t ? -1 : 1)).slice(0, 3), ci = Math.min(s.count, soon.length - 1), cur = soon[ci];
    const cn = cur ? gap(today, cur.d) : 0;

    const notes = Store.list('dash:no:').sort((a, b) => (a.done ? 1 : 0) - (b.done ? 1 : 0) || (b.at || 0) - (a.at || 0));
    const nShown = nOpen ? notes : notes.slice(0, 5);
    const firms = Store.list('dash:fi:').sort((a, b) => ((a.at || '') < (b.at || '') ? -1 : 1)).map((f) => ({ ...f, e: f.s === 1 && f.at && gap(f.at, today) >= RELANCE ? 2 : f.s }));
    const buys = Store.list('dash:bu:').sort((a, b) => (a.at || 0) - (b.at || 0));
    const strip = ({ id, e, ...v }) => v;
    const saveFirm = (f, v) => this.change(() => Store.put('dash:fi:' + f.id, { ...strip(f), ...v }), ['stage']);
    const form = (field, inner, put) => (e) => { e.preventDefault(); const t = this.state[field].trim(); if (t) this.change(() => put(t), inner, { [field]: '' }); };

    const st = Sync.state, last = disk('dashapp:last'), sess = Sync.sess();
    const sync = { out: ['Connecter', '#ffffff', '#ff5a3c'], ok: ['Synchronisé', '#ffffff', '#1fa85a'], idle: ['Synchro…', '#ffffff', '#8fbcff'], offline: ['Hors ligne', '#ffffff', '#ffab5e'], err: ['Synchro en pause', '#ffffff', '#ff5a3c'] }[st];
    const nut = disk('ntsync:sess');
    return {
      root: this.root, L, days, day, dayOpen: !!s.day, calMin: s.day ? '420px' : '0px', calCls: s.day ? 'calopen' : 'calbox', reel: '0\n1\n2\n3\n4\n5\n6\n7\n8\n9',
      today: cap(fr(now, { weekday: 'long', day: 'numeric', month: 'long' })), monthName: cap(fr(first, { month: 'long', year: 'numeric' })),
      prevMonth: goMonth(-1), nextMonth: goMonth(1), sky: SKIES[s.sky], clock: s.clock, nextSky: () => set({ sky: (s.sky + 1) % 4 }),
      stars: Array.from({ length: 14 }, (_, i) => ({ x: (i * 37 + 9) % 97 + '%', y: (i * 23 + 6) % 52 + '%', d: 2 + (i % 4) * 0.7 + 's' })),
      flakes: [11, 0, 1].includes(now.getMonth()) ? Array.from({ length: 22 }, (_, i) => ({ x: (i * 41 + 3) % 99 + '%', s: 4 + (i % 3) * 2 + 'px', d: 7 + (i % 5) * 1.6 + 's', w: -((i * 1.9) % 12) + 's' })) : [],
      links: LINKS.map((l) => ({ name: l[0], url: l[1], c: l[2], d: l[3] })),
      kinds: Object.keys(KINDS).map((k) => ({ name: KINDS[k][0], on: s.kind === k, bg: s.kind === k ? INK : 'transparent', fg: s.kind === k ? '#ffffff' : INK, pick: () => set({ kind: k }) })),
      noteText: s.noteText, evText: s.evText, evTime: s.evTime, exoText: s.exoText, firmText: s.firmText, buyText: s.buyText, email: s.email,
      typeNote: typing('noteText'), typeEv: typing('evText'), typeTime: typing('evTime'), typeExo: typing('exoText'), typeFirm: typing('firmText'), typeBuy: typing('buyText'), typeEmail: typing('email'),
      addNote, addEv, keyNote: (e) => { if (e.key === 'Enter') addNote(); }, keyEv: (e) => { if (e.key === 'Enter') addEv(); },
      pasteNote: (e) => { if (this.paste(e.clipboardData.getData('text'))) e.preventDefault(); },
      platesL: [...plates].reverse(), platesR: plates,
      sport: {
        name: sName, color: SPORTS[sName].c, slide: 'translateX(' + NAMES.indexOf(sName) * 100 + '%)', edit, free: !linked, linked, editLabel: s.edit ? 'Terminé' : 'Modifier les exos',
        progress: !list.length ? 'Séance à définir' : done.length === list.length ? 'Séance finie, bien joué' : done.length ? done.length + (done.length > 1 ? ' exos faits sur ' : ' exo fait sur ') + list.length : 'Prochaine séance',
        exos: list.map((name) => {
          const y = done.includes(name);
          return {
            key: name, name, on: y, bg: y && !s.edit ? INK : 'transparent', fg: y && !s.edit ? '#ffffff' : INK, label: s.edit ? 'Retirer ' + name : name,
            toggle: () => { if (auto.includes(name)) return; if (s.edit) this.change(() => setExos(list.filter((x) => x !== name))); else this.change(() => Store.put('dash:se:' + today, { done: { ...se.done, [sName]: y ? done.filter((x) => x !== name) : [...done, name] }, last: sName })); }
          };
        })
      },
      toggleEdit: () => this.morph({ edit: !s.edit }), addExo: form('exoText', [], (t) => { if (!list.includes(t)) setExos([...list, t]); }),
      sports: NAMES.map((name) => ({ name, on: sName === name, fg: sName === name ? '#ffffff' : INK, pick: () => this.morph({ sport: name, edit: false }) })),
      count: { none: !cur, has: !!cur, digits: digits(cn), word: cn === 0 ? 'c’est aujourd’hui' : cn === 1 ? 'jour avant' : 'jours avant', name: cur ? cur.title : '' },
      counts: soon.length > 1 ? soon.map((c, i) => ({ id: c.id, short: c.title, on: ci === i, bg: ci === i ? INK : 'rgba(20,18,12,.14)', fg: ci === i ? '#ffffff' : INK, pick: () => set({ count: i }) })) : [],
      notes: nShown.map((n) => ({
        ...n, done: !!n.done, link: linkIn(n.text), bg: n.done ? 'rgba(255,255,255,.4)' : '#ffffff', tick: n.done ? INK : 'transparent', strike: n.done ? INK : 'transparent',
        toggle: () => this.change(() => Store.put('dash:no:' + n.id, { ...strip(n), done: !n.done }), ['notes'])
      })),
      noNotes: !notes.length, hasDone: nOpen && notes.some((n) => n.done), clearDone: () => this.change(() => notes.filter((n) => n.done).forEach((n) => Store.del('dash:no:' + n.id)), ['notes']),
      stages: STEPS.map((name, i) => {
        const cards = firms.filter((f) => f.e === i).map((f) => {
          const n = f.at ? gap(f.at, today) : 0, dark = i === 2;
          return {
            id: f.id, n: f.n, bg: dark ? INK : '#ffffff', fg: dark ? '#ffffff' : INK, btn: dark ? '#3a382f' : '#e9eef6',
            sub: i === 0 ? 'Pas encore envoyée' : i === 3 ? 'A répondu' : n <= 0 ? 'Envoyée aujourd’hui' : 'Envoyée il y a ' + n + ' j',
            canBack: i === 1 || i === 3, canRe: dark, canNext: i < 3, backL: f.n + ', étape précédente', nextL: f.n + ', étape suivante', delL: 'Retirer ' + f.n,
            back: () => saveFirm(f, i === 1 ? { s: 0 } : { s: 1, at: i === 2 ? today : f.at }),
            next: () => saveFirm(f, i === 0 ? { s: 1, at: today } : { s: 3 }),
            del: () => this.change(() => Store.del('dash:fi:' + f.id), ['stage'])
          };
        });
        return { name, cards, n: cards.length };
      }),
      addFirm: form('firmText', ['stage'], (t) => Store.put('dash:fi:' + newId(), { n: t, s: 0, at: today })),
      buyZones: [false, true].map((ok) => {
        const items = buys.filter((b) => !!b.ok === ok);
        return {
          name: ok ? 'Commandé' : 'À acheter', bg: ok ? INK : 'rgba(20,18,12,.12)', fg: ok ? '#ffffff' : INK, canAdd: !ok, canClear: ok && items.length > 0,
          clear: () => this.change(() => items.forEach((b) => Store.del('dash:bu:' + b.id)), ['buy']),
          items: items.map((b) => ({ ...b, label: b.name + ', passer en ' + (ok ? 'à acheter' : 'commandé'), toggle: () => this.change(() => Store.put('dash:bu:' + b.id, { ...strip(b), ok: !ok, at: Date.now() }), ['buy']) }))
        };
      }),
      addBuy: form('buyText', ['buy'], (t) => Store.put('dash:bu:' + newId(), { name: t, at: Date.now() })),
      sync: { label: sync[0], bg: sync[1], dot: sync[2] }, sheetOn: s.sheet,
      openSheet: () => { if (!this.calm()) this.pending = { sheet: true }; set({ sheet: true, msg: '', email: s.email || (nut && nut.email) || '' }); },
      closeSheet: () => set({ sheet: false }), login: (e) => this.login(e),
      syncNow: async () => { set({ msg: 'Synchro…' }); await Sync.run(); set({ msg: Sync.state === 'ok' ? 'À jour.' : 'Pas possible : ' + Sync.err }); },
      logout: () => { disk('dashapp:sess', null); disk('dashapp:seen', null); Sync.set('out'); set({ msg: 'Déconnecté. Tes données restent sur cet appareil.' }); },
      sheet: {
        out: !sess, in: !!sess, msg: s.msg, title: sess ? 'Tu es connecté' : 'Connecte cet appareil',
        text: sess ? sess.email + (last ? ', dernière synchro ' + fr(new Date(last), { day: 'numeric', month: 'long' }) + ' à ' + new Date(last).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '') : 'Utilise le compte de Suivi nutrition. À faire une seule fois par appareil, ensuite il reste connecté.'
      }
    };
  }
}
ReactDOM.createRoot(document.getElementById('app')).render(React.createElement(Dash));
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').then((r) => document.addEventListener('visibilitychange', () => { if (!document.hidden) r.update().catch(() => {}); })).catch(() => {}));
