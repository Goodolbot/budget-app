'use strict';
// Solo codice: dati e piano arrivano dal repo privato, il token resta sul dispositivo (sul PC cifrato con password).
const API = 'https://api.github.com/repos/Goodolbot/actual-widget/contents/';
const $ = s => document.querySelector(s);
// ---------- Memoria del dispositivo ----------
// Sul telefono resta com'era. Sul PC tutto (token, chiave, dati, modifiche) sta in un solo blocco
// cifrato con la password: AES-GCM, chiave derivata con PBKDF2. La password non viene mai salvata.
const isPC = matchMedia('(pointer:fine)').matches, ITER = 600000, IDLE = 5 * 60e3;
let locking = false, mem = null, vkey = null, vmeta = null, dirty = false, writing = null, epoch = 0, lastUse = 0;
const hasVault = () => localStorage.getItem('budget.vault') !== null;
const load = (k, d) => { try { const v = mem ? mem[k] : hasVault() ? null : JSON.parse(localStorage.getItem('budget.' + k)); return v == null ? d : v; } catch { return d; } };
const save = (k, v) => { if (mem) { mem[k] = v; persist(); } else if (!hasVault()) localStorage.setItem('budget.' + k, JSON.stringify(v)); };
const b64 = u => { let s = ''; for (const x of u) s += String.fromCharCode(x); return btoa(s); };
const unb64 = t => Uint8Array.from(atob(t), c => c.charCodeAt(0));
async function derive(pass, salt, iter) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function seal(key, meta, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return JSON.stringify({ ...meta, iv: b64(iv), box: b64(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj))))) });
}
async function unseal(key, text) {
  const v = JSON.parse(text);
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(v.iv) }, key, unb64(v.box))));
}
// Una scrittura alla volta: se arrivano altre modifiche si riscrive l'ultima versione
function persist() {
  dirty = true;
  return writing ||= (async () => {
    try { while (dirty && mem) { dirty = false; localStorage.setItem('budget.vault', await seal(vkey, vmeta, mem)); } }
    catch { note = 'Non riesco a salvare su questo PC: le ultime modifiche potrebbero andare perse.'; }
    finally { writing = null; }
  })();
}
// Cifra tutto con una password nuova e cancella le copie in chiaro solo dopo aver riletto il blocco
async function newVault(pass, content) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), meta = { v: 1, iter: ITER, salt: b64(salt) }, key = await derive(pass, salt, ITER);
  const text = await seal(key, meta, content); await unseal(key, text);
  if (writing) await writing;
  localStorage.setItem('budget.vault', text);
  if (await unseal(key, localStorage.getItem('budget.vault')).then(() => true)) Object.keys(localStorage).filter(k => k.startsWith('budget.') && k !== 'budget.vault').forEach(k => localStorage.removeItem(k));
  mem = content; vkey = key; vmeta = meta;
}
async function openVault(pass) {
  const text = localStorage.getItem('budget.vault'), v = JSON.parse(text), key = await derive(pass, unb64(v.salt), v.iter);
  const content = await unseal(key, text); // password sbagliata: qui si ferma
  return { content, key, meta: { v: v.v, iter: v.iter, salt: v.salt } };
}
async function lock(msg) {
  if (!mem || locking) return;
  if (syncTimer || syncing) { locking = true; $('#nav').hidden = true; $('#app').innerHTML = '<p class="mut" style="text-align:center;margin-top:20vh">Salvo le ultime modifiche...</p>'; await Promise.race([syncTimer ? syncNow() : syncing, pause(4000)]); locking = false; if (!mem) return; }
  epoch++; if (dirty || writing) await persist();
  mem = vkey = vmeta = null; hydrate(); lockScreen('open', msg);
}
function hydrate() {
  data = load('data', null); edits = load('edits', {}); adj = load('adj', {}); yearly = load('yearly', null); missions = load('missions', {});
  view = 'mese'; sel = -1; month = null; note = ''; query = ''; clearTimeout(syncTimer); syncTimer = null; syncAt = null; syncErr = ''; loadEntries(); ask = { amount: '', id: null }; waiting = false;
}
function plainStore() {
  const out = {};
  for (const k of Object.keys(localStorage)) if (k.startsWith('budget.') && k !== 'budget.vault') try { out[k.slice(7)] = JSON.parse(localStorage.getItem(k)); } catch { /* voce rovinata: si salta */ }
  return out;
}
function lockScreen(mode = hasVault() ? 'open' : 'new', msg = '') {
  const T = { open: ['Budget', msg, 'Sblocca'], new: ['Proteggi i dati su questo PC', 'Scegli una password. La chiederò a ogni apertura e dopo 5 minuti che non usi l\'app.', 'Attiva'], change: ['Cambia password', '', 'Cambia'], forgot: ['Ricominciare da capo?', 'Senza password questi dati non si possono recuperare. Li cancello da questo PC e reinserisci token e chiave. Actual e il telefono non cambiano.', 'Cancella da questo PC'] }[mode];
  const f = (id, t) => `<label class="mut" for="${id}">${t}</label><input id="${id}" type="password" autocomplete="off" spellcheck="false">`;
  $('#nav').hidden = true;
  $('#app').innerHTML = `<form class="lock"><h1>${T[0]}</h1><p class="mut">${esc(T[1])}</p>${mode === 'open' ? f('p0', 'Password') : mode === 'change' ? f('p0', 'Password attuale') : ''}${mode === 'new' || mode === 'change' ? f('p1', 'Password nuova, almeno 8 caratteri') + f('p2', 'Ripeti la password') + '<p class="mut">Quattro parole a caso vanno benissimo. Non farla salvare al browser: tienila nell\'app Password.</p>' : ''}<p id="perr" class="bad" aria-live="polite"></p><button class="btn pri" id="pgo">${T[2]}</button>${mode === 'open' ? '<button type="button" class="link" id="palt">Ho dimenticato la password</button>' : mode === 'new' ? '' : '<button type="button" class="link" id="palt">Annulla</button>'}</form>`;
  const F = $('.lock'), say = t => { $('#perr').textContent = t; }, val = id => $('#' + id).value;
  if (F.querySelector('input')) F.querySelector('input').focus();
  if ($('#palt')) $('#palt').onclick = () => mode === 'open' ? lockScreen('forgot') : mode === 'forgot' ? lockScreen('open') : draw();
  F.onsubmit = async e => {
    e.preventDefault();
    if ($('#pgo').disabled) return;
    if (mode === 'forgot') { localStorage.removeItem('budget.vault'); return lockScreen('new'); }
    if (mode !== 'open') {
      if (val('p1').length < 8) return say('È troppo corta: servono almeno 8 caratteri.');
      if (val('p1') !== val('p2')) return say('Le due password non coincidono.');
    }
    $('#pgo').disabled = true; say('');
    try {
      if (mode === 'new') await newVault(val('p1'), plainStore());
      else {
        let o; try { o = await openVault(val('p0')); } catch { $('#pgo').disabled = false; say('Password sbagliata.'); $('#p0').select(); return; }
        if (mode === 'open') { mem = o.content; vkey = o.key; vmeta = o.meta; }
        else { await newVault(val('p1'), mem); draw(); return; }
      }
    } catch { $('#pgo').disabled = false; return say('Non riesco a salvare su questo PC. Controlla che il browser non sia in modalità privata.'); }
    lastUse = Date.now(); hydrate(); start();
  };
}
function start() { loadEntries(); if (data) draw(); refresh(); }
function boot() {
  if (hasVault() || isPC) lockScreen(); else start();
  ['pointerdown', 'pointermove', 'keydown', 'wheel'].forEach(t => addEventListener(t, () => { if (mem && Date.now() - lastUse < IDLE) lastUse = Date.now(); }, { passive: true }));
  const check = () => { if (mem && Date.now() - lastUse >= IDLE) lock('Bloccata dopo 5 minuti senza usarla.'); };
  setInterval(check, 5000); document.addEventListener('visibilitychange', check);
  // Un'altra scheda ha riscritto i dati: questa si blocca, cosi' non li sovrascrive con una copia vecchia
  addEventListener('storage', e => { if (e.key === 'budget.vault' && mem) { epoch++; dirty = false; mem = vkey = vmeta = null; hydrate(); lockScreen(undefined, 'Hai aperto Budget in un\'altra scheda.'); } });
}
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const eur = n => (n < -0.5 ? '−' : '') + Math.abs(Math.round(n)).toLocaleString('it-IT', { useGrouping: 'always' }) + ' €';
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);

let data = load('data', null), view = 'mese', sel = -1, showAll = false, grown = false, month = null, note = '';
let edits = load('edits', {}), adj = load('adj', {}); // adj: correzioni a mano ai salvadanai

async function getFile(name, token, ref = '') {
  const r = await fetch(API + name + ref, { cache: 'no-store', headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github.raw+json' } });
  if (!r.ok) throw Object.assign(new Error(name.split('/').pop()), { status: r.status });
  return r.json();
}
const bytes = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
const validKey = k => { try { return bytes(k).length === 32; } catch { return false; } };
async function open_(box, key) {
  try {
    const k = await crypto.subtle.importKey('raw', bytes(key), 'AES-GCM', false, ['decrypt']);
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(box.iv) }, k, bytes(box.data))));
  } catch { throw Object.assign(new Error('chiave'), { status: 'key' }); }
}
let waiting = false; // true finche' GitHub non ha ancora creato il file cifrato
async function refresh() {
  if (isPC && !mem) return;
  const turn = epoch; // se nel frattempo l'app si blocca, la risposta si butta
  const token = load('token', null);
  if (!token) return setup();
  try {
    let box = null;
    try { box = await getFile('app.enc.json', token, '?ref=app-data'); } catch (e) { if (e.status !== 404) throw e; }
    if (box) {
      const key = load('key', null);
      if (!key) return setup('Manca la chiave dei dati.');
      const fresh = await open_(box, key); if (turn !== epoch) return;
      data = fresh; waiting = false;
    } else {
      // Passaggio alla versione cifrata: fino al primo giro valgono ancora i vecchi file
      const [config, history] = await Promise.all([getFile('data/app-config.json', token), getFile('data/history.json', token)]);
      if (turn !== epoch) return;
      data = { config, history }; waiting = true;
    }
    save('data', data); note = '';
  } catch (e) {
    if (turn !== epoch) return;
    if (e.status === 401) return setup('Token scaduto o sbagliato: inseriscine uno nuovo.');
    if (e.status === 'key') return setup('Questa chiave non apre i dati: dev\'essere uguale al secret APP_KEY.');
    if (e.status === 403 || e.status === 404) note = 'GitHub non dà accesso a ' + e.message + ': controlla i permessi del token.';
    else note = 'Sei offline: vedi gli ultimi dati salvati.';
    if (!data) return setup(note);
  }
  draw(); syncNow();
}

// ---------- Calcoli ----------
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const daysIn = m => new Date(+m.slice(0, 4), +m.slice(5), 0).getDate();
const label = m => { const t = new Date(+m.slice(0, 4), m.slice(5) - 1, 1).toLocaleDateString('it-IT', { month: 'long', year: 'numeric' }); return t[0].toUpperCase() + t.slice(1); };
const MONTHS = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
const num = t => { t = t.replace(/[€\s]/g, ''); if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.'); else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, ''); return t === '' ? NaN : Number(t); };
// Elenco delle spese annuali: una per riga, "nome importo mese" (il mese e' facoltativo)
let yearly = load('yearly', null);
function parseYearly(text) {
  return text.split('\n').map(x => x.trim()).filter(Boolean).map(l => {
    const m = l.match(/^(.+?)\s+([\d.,]+)\s*€?(?:\s+([a-zà]{3,}))?$/i), amount = m ? num(m[2]) : NaN;
    const month = m && m[3] ? MONTHS.indexOf(m[3].slice(0, 3).toLowerCase()) + 1 : null;
    if (!m || !(amount > 0) || month === 0) throw new Error(l);
    return { name: m[1], amount, month };
  });
}
// Quota mensile arrotondata ai 5 euro superiori
const annualOf = m => { const p = savedPlan(m); return p ? p.annual : annualNow(); };
const annualNow = () => yearly && yearly.length ? Math.ceil(sum(yearly, x => x.amount) / 60) * 5 : data.config.annual;
const budgetOf = (s, m) => { const p = savedPlan(m); return p && s.id in p.b ? p.b[s.id] : edits[s.id] ?? s.budget; };
function plan(m) {
  const c = data.config, p = savedPlan(m), pie = sum(c.slices, s => budgetOf(s, m)), holiday = p ? p.holiday : edits.holiday ?? c.holiday, income = p ? p.income : edits.income ?? c.income;
  return { pie, holiday, income, rest: income - c.fixed - annualOf(m) - c.invest - holiday - pie };
}
function months() {
  const list = data.history.months.map(m => m.month).filter(m => m >= data.config.firstMonth), t = today().slice(0, 7);
  return list.includes(t) ? list : [...list, t];
}
function spentIn(m) {
  const h = data.history.months.find(x => x.month === m), out = {};
  for (const e of h ? h.expenses : []) out[e.name] = (out[e.name] || 0) + e.spent;
  return out;
}
// Quanto si puo' mettere via: entrate meno tutto il resto. Nel mese in corso i budget
// non ancora spesi restano riservati; nei mesi chiusi conta la spesa vera.
function putAside(m) {
  const c = data.config, P = plan(m), spent = spentIn(m), open = m >= today().slice(0, 7), before = m < c.start;
  const h = data.history.months.find(x => x.month === m);
  const got = sum((h ? h.income : []).filter(x => x.name !== 'Starting Balances'), x => x.amount);
  const income = open ? Math.max(P.income, got) : got;
  const fix = total(spent, c.fixedCats), inv = total(spent, c.investCats);
  // Da quando parte il piano, vacanze e spese annuali escono dai salvadanai
  const jar = (quota, cats) => before ? Math.max(quota, total(spent, cats)) : quota;
  const parts = [
    [got > P.income || !open ? 'Entrate arrivate' : 'Entrate previste', income],
    ['Spese fisse', -(open ? Math.max(c.fixed, fix) : fix)],
    ['Torta', -sum(c.slices, s => { const v = total(spent, s.cats); return open ? Math.max(budgetOf(s, m), v) : v; })],
    ['Vacanze', -jar(P.holiday, c.holidayCats)], ['Spese annuali', -jar(annualOf(m), c.annualCats)],
    [c.investLabel || 'Investimenti', -(open ? Math.max(c.invest, inv) : inv)],
  ];
  // Categorie di rimborso: quello che rientra si somma, quello anticipato si toglie
  const back = -total(spent, c.ignoreCats);
  if (Math.abs(back) >= 0.5) parts.push([back > 0 ? 'Rimborsi ricevuti' : 'Anticipi da farti rimborsare', back]);
  const other = sum(Object.entries(spent).filter(([n]) => !known().has(n)), ([, v]) => Math.max(0, v));
  if (other) parts.push(['Non nel piano', -other]);
  return { amount: sum(parts, x => x[1]), parts, open };
}
const known = () => { const c = data.config; return new Set([...c.slices.flatMap(x => x.cats), ...c.fixedCats, ...c.annualCats, ...c.holidayCats, ...c.investCats, ...c.ignoreCats, ...(c.depositCats || [])]); };
const nextTrip = () => (data.config.trips || []).find(x => x.to >= today());
const total = (spent, cats) => sum(cats, c => spent[c] || 0);
function streak() {
  const t = today().slice(0, 7), closed = months().filter(m => m >= data.config.start && m < t).reverse();
  let n = 0;
  for (const m of closed) { const s = spentIn(m); if (sum(data.config.slices, x => Math.max(0, total(s, x.cats))) > plan(m).pie) break; n++; }
  return n;
}

// ---------- Sincronizzazione ----------
// Ogni modifica fatta a mano e' una voce con la sua ora: tra due dispositivi vince la piu' recente, voce per voce.
// Il file sta nel repo privato budget-sync, cifrato con la chiave dei dati.
const SYNC = 'https://api.github.com/repos/Goodolbot/budget-sync/contents/stato.enc.json', AAD = new TextEncoder().encode('budget-sync-1');
let ent = null, syncing = null, again = false, syncTimer = null, syncAt = null, syncErr = '', lastTouch = 0;
const canon = v => v && typeof v === 'object' ? Array.isArray(v) ? '[' + v.map(canon).join() + ']' : '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join() + '}' : JSON.stringify(v ?? null);
const pause = ms => new Promise(r => setTimeout(r, ms));
// La prima volta le modifiche gia' presenti non hanno un'ora: quelle del telefono vincono su quelle del PC
function loadEntries() {
  ent = load('ent', null);
  if (ent) return;
  ent = {};
  const t = isPC ? 1 : 2, put = (p, o) => Object.entries(o || {}).forEach(([k, v]) => { ent[p + k] = { v, t }; });
  put('edits.', edits); put('adj.', adj); put('missions.', missions); if (yearly) ent.yearly = { v: yearly, t };
  save('ent', ent);
}
function touch(k, v, t) {
  ent[k] = { v: v === undefined ? null : JSON.parse(JSON.stringify(v)), t: t ?? Math.max(Date.now(), (ent[k] ? ent[k].t : 0) + 1) };
  save('ent', ent); lastTouch = Date.now();
  if (load('stok', null)) { clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, 2500); }
}
function merge(a, b) {
  const out = { ...a };
  for (const [k, y] of Object.entries(b)) { const x = out[k]; if (!x || y.t > x.t || (y.t === x.t && canon(y.v) > canon(x.v))) out[k] = y; }
  return out;
}
// Riporta le voci nelle variabili dell'app; dice se e' cambiato qualcosa
function applyEntries() {
  const old = canon([edits, adj, missions, yearly]), pick = p => Object.fromEntries(Object.entries(ent).filter(([k, x]) => k.startsWith(p) && x.v !== null).map(([k, x]) => [k.slice(p.length), x.v]));
  edits = pick('edits.'); adj = pick('adj.'); missions = pick('missions.'); yearly = ent.yearly ? ent.yearly.v : null;
  save('edits', edits); save('adj', adj); save('missions', missions); save('yearly', yearly);
  return old !== canon([edits, adj, missions, yearly]);
}
// Budget del mese in corso, salvato solo dopo aver letto le modifiche dell'altro dispositivo.
// I mesi chiusi non si toccano piu': "mese centrato" resta vero anche se poi cambi budget.
function snapshot() {
  const m = today().slice(0, 7), P = plan(), v = { b: Object.fromEntries(data.config.slices.map(s => [s.id, budgetOf(s)])), holiday: P.holiday, income: P.income, annual: annualOf() };
  const k = 'plan.' + m; if (!ent[k] || canon(ent[k].v) !== canon(v)) ent[k] = { v, t: Math.max(Date.now(), (ent[k] ? ent[k].t : 0) + 1) };
}
function savedPlan(m) {
  if (!m || !ent || m >= today().slice(0, 7)) return null;
  const all = Object.keys(ent).filter(x => x.startsWith('plan.')).sort(), k = all.filter(x => x.slice(5) <= m).pop() || all[0]; // mese mai aperto: vale l'ultimo salvato prima, o il primo di tutti
  return k ? ent[k].v : null;
}
const syncFail = (code, text) => Object.assign(new Error(text), { code });
async function syncOnce(turn) {
  const tok = load('stok', null), raw = load('key', null), H = { Authorization: 'Bearer ' + tok, Accept: 'application/vnd.github+json' };
  const key = await crypto.subtle.importKey('raw', unb64(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const check = r => {
    if (r.status === 401) throw syncFail(401, 'Il token di sincronizzazione è scaduto o sbagliato.');
    if (r.status === 403 || r.status === 404) throw syncFail(403, 'Il token di sincronizzazione non può scrivere in budget-sync: controlla repo e permessi.');
    if (!r.ok) throw syncFail(r.status, 'GitHub non risponde bene: riprovo più tardi.');
  };
  for (let i = 0; i < 5; i++) {
    const r = await fetch(SYNC, { cache: 'no-store', headers: H });
    let remote = null, sha;
    if (r.status !== 404) {
      check(r); const f = await r.json(); sha = f.sha;
      try {
        const box = JSON.parse(new TextDecoder().decode(unb64(f.content.replace(/\s/g, ''))));
        remote = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv), additionalData: AAD }, key, unb64(box.data))));
      } catch { throw syncFail('key', 'Le modifiche salvate usano un\'altra chiave: controlla la chiave dei dati.'); }
    }
    if (turn !== epoch) return;
    ent = merge(ent, remote || {});
    const changed = applyEntries(); snapshot(); save('ent', ent);
    const el = document.activeElement, busy = el && (el.matches('textarea,select,input:not([type=range])') || (el.type === 'range' && Date.now() - lastTouch < 1500));
    if (changed && !busy && !locking) draw();
    if (remote && canon(remote) === canon(ent)) return;
    const iv = crypto.getRandomValues(new Uint8Array(12)), body = JSON.stringify(ent);
    const data_ = b64(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: AAD }, key, new TextEncoder().encode(body))));
    const w = await fetch(SYNC, { method: 'PUT', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'sync', content: btoa(JSON.stringify({ v: 1, iv: b64(iv), data: data_ })), ...(sha ? { sha } : {}) }) });
    if (w.status !== 409 && w.status !== 422) { check(w); return; }
    await pause(400 * (i + 1)); // l'altro dispositivo ha scritto nel frattempo: rileggo e riunisco
  }
  throw syncFail('busy', 'Non riesco a salvare le modifiche: riprovo più tardi.');
}
function syncNow() {
  clearTimeout(syncTimer); syncTimer = null;
  if (!data || !ent || !load('stok', null) || !load('key', null)) return Promise.resolve();
  if (syncing) { again = true; return syncing; }
  const turn = epoch;
  return syncing = (async () => {
    try { do { again = false; await syncOnce(turn); } while (again && turn === epoch); if (turn === epoch) { syncAt = new Date(); syncErr = ''; } }
    catch (e) { if (turn === epoch) syncErr = e.code ? e.message : 'Sei offline: le modifiche partono appena torni in rete.'; }
    finally { syncing = null; if (turn === epoch) showSync(); else if (again) syncNow(); }
  })();
}
const syncText = () => !load('stok', null) ? 'Sincronizzazione non attiva: aggiungi il token in "Token e chiave".' : syncErr || (syncAt ? `Sincronizzato alle ${syncAt.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}` : 'Sincronizzo...');
function showSync() { const e = $('#sy'); if (e) { e.textContent = syncText(); e.className = syncErr ? 'warn' : 'mut'; }
  const old = $('#sa'), bad = view !== 'budget' && !$('#nav').hidden && /token|chiave/.test(syncErr);
  if (old) old.remove();
  if (bad) $('#app').insertAdjacentHTML('afterbegin', `<p class="warn" id="sa">${esc(syncErr)}</p>`);
}

// ---------- Schermate ----------
function setup(msg) {
  $('#nav').hidden = true;
  $('#app').innerHTML = `<h1 class="su">Budget</h1><div class="card su"><p>Token e chiave restano solo su questo dispositivo.</p>
<label class="mut" for="tok">Token GitHub</label><input id="tok" class="sec" type="text" name="budget-tok" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" data-1p-ignore data-lpignore="true" data-bwignore placeholder="${load('token', null) ? 'già salvato' : 'github_pat_...'}">
<label class="mut" for="key" style="display:block;margin-top:12px">Chiave dei dati</label><input id="key" class="sec" type="text" name="budget-key" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" data-1p-ignore data-lpignore="true" data-bwignore placeholder="${load('key', null) ? 'già salvata' : 'se ne hai già una'}">
<label class="mut" for="stk" style="display:block;margin-top:12px">Token di sincronizzazione (facoltativo)</label><input id="stk" class="sec" type="text" name="budget-stk" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" data-1p-ignore data-lpignore="true" data-bwignore placeholder="${load('stok', null) ? 'già salvato' : 'quello di budget-sync'}">
<p id="err" class="bad" aria-live="polite">${esc(msg || '')}</p><div class="btns"><button class="btn pri" id="go">Entra</button></div></div>`;
  $('#go').onclick = () => {
    const t = $('#tok').value.trim(), k = $('#key').value.trim();
    const say = x => { $('#err').textContent = x; }, isTok = x => /^(github_pat_|ghp_)\w{20,}$/.test(x);
    // Un valore del tipo sbagliato non deve mai sostituire quello buono gia' salvato
    if (t && !isTok(t)) return say('Quello nel primo campo non è un token GitHub: deve iniziare con github_pat_. Svuota il campo se il token è già salvato.');
    if ($('#stk').value.trim() && !isTok($('#stk').value.trim())) return say('Il token di sincronizzazione deve iniziare con github_pat_.');
    if (!t && !load('token', null)) return say('Manca il token.');
    if (k && !validKey(k)) { $('#err').textContent = 'La chiave non è completa: copiala di nuovo.'; return; }
    const q = $('#stk').value.trim(); if (q) { save('stok', q); syncErr = ''; syncAt = null; }
    if (t) save('token', t);
    if (k) save('key', k);
    $('#err').textContent = 'Carico...'; refresh();
  };
}
function keyCard() {
  if (!waiting) return '';
  return `<div class="card" id="kc"><b>Attiva la cifratura</b>${load('key', null) ? `<p class="mut">Copia la chiave e salvala su GitHub come secret APP_KEY e nell'app Password. Poi avvia il workflow.</p><div class="btns"><button class="btn pri" id="kcopy">Copia la chiave</button><button class="btn" id="kre">Ricontrolla</button></div><p class="ok" id="kmsg" aria-live="polite"></p>` : '<p class="mut">Creo una chiave su questo telefono. Con quella i tuoi dati su GitHub diventano illeggibili.</p><div class="btns"><button class="btn pri" id="knew">Crea la chiave</button></div>'}</div>`;
}
function bindKeyCard() {
  if ($('#knew')) $('#knew').onclick = () => { save('key', btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))); draw(); };
  if ($('#kcopy')) $('#kcopy').onclick = async () => {
    try { await navigator.clipboard.writeText(load('key', '')); $('#kmsg').textContent = 'Copiata.'; }
    catch { $('#kmsg').innerHTML = `<input type="text" readonly aria-label="Chiave" value="${esc(load('key', ''))}">`; $('#kmsg input').select(); }
  };
  if ($('#kre')) $('#kre').onclick = () => { $('#kmsg').textContent = 'Controllo...'; refresh(); };
}
function draw() {
  $('#nav').hidden = false;
  $('#nav').innerHTML = [['mese', 'Mese'], ['jars', 'Salvadanai'], ['budget', 'Budget']].map(([k, t]) => `<button data-v="${k}" aria-pressed="${view === k}">${t}</button>`).join('');
  $('#nav').querySelectorAll('button').forEach(b => b.onclick = () => { view = b.dataset.v; draw(); scrollTo(0, 0); });
  ({ mese: drawMonth, jars: drawJars, budget: drawBudget })[view]();
  $('#app').insertAdjacentHTML('afterbegin', keyCard()); bindKeyCard();
  if (note) $('#app').insertAdjacentHTML('afterbegin', `<p class="warn">${esc(note)}</p>`);
  showSync();
}

const TAU = 2 * Math.PI, C0 = 165, R0 = 70, R = 150;
const pt = (r, a) => (C0 + r * Math.cos(a)).toFixed(1) + ' ' + (C0 + r * Math.sin(a)).toFixed(1);
// Spicchio ad anello con spazio costante tra uno e l'altro
function ring(r1, a, b) {
  const g1 = 7 / r1, g0 = Math.min(7 / R0, Math.max(0, (b - a) / 2 - 0.01)), big = b - a > Math.PI ? 1 : 0, g = Math.min(g1, Math.max(0, (b - a) / 2 - 0.01));
  return `M${pt(r1, a + g)}A${r1} ${r1} 0 ${big} 1 ${pt(r1, b - g)}L${pt(R0, b - g0)}A${R0} ${R0} 0 ${big} 0 ${pt(R0, a + g0)}Z`;
}
// Il piano salvato ha i colori della prima versione: qui diventano quelli su fondo scuro
const BRIGHT = { '#f47230': '#ff7a4d', '#257de0': '#4c9dff', '#00b894': '#1fd1a5', '#f2a600': '#ffc53d', '#ee7fac': '#ff86b8', '#008a17': '#7bd957', '#6a4ce2': '#9b87ff' };
const colorOf = s => BRIGHT[s.color] || s.color;

// Livello: cresce con i mesi di vita normale coperti dal fondo emergenze
function level(X) {
  const month = data.config.fixed + annualOf() + plan().pie, steps = [1, 3, 6];
  const n = steps.filter(x => X.emergency >= x * month).length, goal = (steps[n] || 6) * month;
  return { n, goal, month, pct: Math.min(100, Math.floor(X.emergency / goal * 100)), next: steps[n] };
}
const blocks = pct => `<div class="blk" aria-hidden="true">${Array.from({ length: 12 }, (_, i) => `<i class="${i < Math.round(pct / 100 * 12) ? 'on' : ''}"></i>`).join('')}</div>`;
const levelCard = X => { const L = level(X); return `<div class="card" style="display:flex;gap:14px;align-items:center"><div class="lv"><span>LIV</span><b>${L.n}</b></div><div style="flex:1"><div style="display:flex;justify-content:space-between"><span>Fondo emergenze</span><b>${L.pct}%</b></div>${blocks(L.pct)}<div class="mut">${L.next ? `Livello ${L.n + 1} a ${eur(L.goal)}` : 'Livello massimo raggiunto'}</div></div></div>`; };

// Missione del mese: la fetta che di solito sfora di piu', da tenere nel budget.
// Si sceglie una volta e resta quella fino a fine mese.
let missions = load('missions', {});
function mission(m) {
  if (missions[m] || m < data.config.start || m !== today().slice(0, 7)) return missions[m] || null;
  const past = data.history.months.map(x => x.month).filter(x => x < m && x >= data.config.firstMonth).slice(-3);
  if (!past.length) return null;
  const mid = a => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const prev = missions[past[past.length - 1]], won = prev && data.config.slices.some(s => s.id === prev.id && total(spentIn(past[past.length - 1]), s.cats) <= prev.target + 1);
  const best = data.config.slices.filter(s => budgetOf(s) > 0 && !(won && s.id === prev.id)).map(s => ({ s, x: mid(past.map(p => Math.max(0, total(spentIn(p), s.cats)))) / budgetOf(s) })).sort((a, b) => b.x - a.x)[0];
  if (!best) return null;
  missions[m] = { id: best.s.id, target: budgetOf(best.s) }; save('missions', missions); touch('missions.' + m, missions[m], 1);
  return missions[m];
}
const badges = () => Object.entries(missions).filter(([m, x]) => { const s = data.config.slices.find(y => y.id === x.id); return s && m < today().slice(0, 7) && data.history.months.some(h => h.month === m) && total(spentIn(m), s.cats) <= x.target + 1; }).length;
function missionCard(m, d, n) {
  const c = data.config, x = mission(m), s = x && c.slices.find(y => y.id === x.id);
  if (!s) return m === today().slice(0, 7) && m < c.start ? `<div class="card"><div class="warn" style="font-weight:600">Missione del mese</div><div style="font-size:19px;font-weight:500">La prima parte a ${label(c.start).split(' ')[0].toLowerCase()}</div><div class="mut">Una fetta da tenere nel budget. Se ci riesci, vinci un badge.</div></div>` : '';
  const v = Math.max(0, total(spentIn(m), s.cats)), lost = v > x.target + 1, fast = !lost && v / x.target > d / n * 1.08, end = m < today().slice(0, 7);
  const t = lost ? ['bad', end ? 'Non riuscita' : 'Persa per questo mese'] : end ? ['ok', 'Riuscita: +1 badge'] : fast ? ['warn', `Sei a ${eur(v)}: attento`] : ['ok', `Sei a ${eur(v)}: bene così`];
  return `<div class="card"><div style="display:flex;justify-content:space-between"><span class="warn" style="font-weight:600">Missione del mese</span><span class="mut">${end || lost ? '' : '+1 badge'}</span></div><div style="font-size:19px;font-weight:500">${esc(s.name)} entro ${eur(x.target)}</div><div class="bar"><i style="width:${Math.min(100, v / x.target * 100)}%;background:${esc(colorOf(s))}"></i></div><div class="${t[0]}">${t[1]}</div></div>`;
}

function tripCard() {
  const t = today(), trip = nextTrip();
  if (!trip) return '';
  const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
  const mv = data.movements && data.movements.trips.find(x => x.name === trip.name);
  const used = mv ? Math.max(0, mv.spent) : 0, left = trip.budget - used;
  const on = t >= trip.from, n = days(on ? t : trip.from, trip.to) + 1;
  return `<div class="card"><div style="display:flex;justify-content:space-between"><b>${esc(trip.name)}</b><span class="mut">${on ? `ancora ${n} ${n === 1 ? 'giorno' : 'giorni'}` : `tra ${days(t, trip.from)} giorni`}</span></div>
<div class="bar"><i style="width:${Math.min(100, used / trip.budget * 100)}%;background:#ff7a4d"></i></div><div class="${left < 0 ? 'bad' : 'mut'}">${left < 0 ? `Sforato di ${eur(-left)}` : `${eur(left)} da spendere, ${eur(left / n)} al giorno`}</div></div>`;
}

// Previsione: ritmo di questo mese, corretto con quello solito finche' il mese e' giovane.
// Le spese grosse isolate contano, ma non si ripetono nella proiezione.
function forecast(s, b, v, d, n) {
  const mv = data.movements && data.movements.month === today().slice(0, 7) ? data.movements.list.filter(t => s.cats.includes(t.category)) : [];
  const usual = Math.max(0, v - sum(mv.filter(t => t.amount > b * 0.4), t => t.amount)), w = d / n;
  return v + (n - d) * (w * usual / d + (1 - w) * (s.typical || b) / n);
}
function staleCard() {
  const days = x => Math.floor((Date.parse(today()) - Date.parse(x)) / 864e5), out = [];
  const last = data.account && data.account.lastDate, upd = Date.now() - Date.parse(data.history.updatedAt);
  if (last && days(last) >= 5) out.push(`L'ultimo movimento della banca è di ${days(last)} giorni fa: sincronizza Actual.`);
  if (upd > 36 * 36e5) out.push(`GitHub non aggiorna i dati da ${Math.floor(upd / 864e5) || 1} ${upd < 48 * 36e5 ? 'giorno' : 'giorni'}: controlla il workflow.`);
  return out.length ? `<div class="card warn"><b>Dati vecchi</b>${out.map(x => `<div>${x}</div>`).join('')}</div>` : '';
}
// "Posso permettermelo?"
function afford(amount, id) {
  const c = data.config, P = plan(), X = pots(), t = today(), m = t.slice(0, 7), spent = spentIn(m);
  const wait = over => P.rest > 0 && over >= 1 ? `Il fondo emergenze ritarda di circa ${Math.max(1, Math.round(over / P.rest * 30))} giorni.` : '';
  if (id === 'holiday') {
    const trip = nextTrip(), mv = trip && data.movements && data.movements.trips.find(x => x.name === trip.name);
    const kept = trip ? Math.max(0, trip.budget - (mv ? mv.spent : 0)) : 0, have = Math.max(0, X.real.holiday - kept), over = amount - have;
    if (over <= 0) return ['ok', 'Sì', `Nel salvadanaio Vacanze restano ${eur(-over)}${kept ? `, oltre ai ${eur(kept)} per ${trip.name}` : ''}.`];
    const why = `Nel salvadanaio ci sono ${eur(have)} liberi${kept ? `, perché ${eur(kept)} servono per ${trip.name}` : ''}: ne mancano ${eur(over)}.`;
    return ['bad', 'Non ancora', `${why}${P.holiday ? ` Ci arrivi tra ${Math.ceil(over / P.holiday)} stipendi.` : ''}`];
  }
  const s = c.slices.find(x => x.id === id), b = budgetOf(s), left = b - Math.max(0, total(spent, s.cats)), over = amount - Math.max(0, left), n = daysIn(m) - +t.slice(8) + 1;
  // La fetta da sola non basta: conta anche quanto resta nel mese intero
  const all = P.pie - sum(c.slices, x => Math.max(0, total(spent, x.cats))), broke = all < -1;
  if (amount <= left && amount <= all) return ['ok', 'Sì', `Ci sta in ${s.name}: ti restano ${eur(left - amount)}, cioè ${eur((left - amount) / n)} al giorno.`];
  const next = amount <= b ? ` Se aspetti il mese prossimo ci sta tutta.` : ` Costa più dell'intera fetta (${eur(b)}).`;
  if (broke) return ['bad', 'Meglio di no', `Questo mese sei già oltre di ${eur(-all)}${amount <= left ? `, anche se in ${s.name} restano ${eur(left)}` : ''}.${next}`];
  if (amount <= left) return ['warn', 'Puoi, ma sfori', `In ${s.name} ci sta, ma nel mese restano solo ${eur(Math.max(0, all))}: andresti oltre di ${eur(amount - Math.max(0, all))}.${next}`];
  if (X.balance === null || over <= X.free) return ['warn', 'Puoi, ma sfori', `${left < 0 ? `${s.name} è già oltre: sfori di altri ${eur(over)}.` : `${s.name} va oltre di ${eur(over)}.`} ${wait(over)}${next}`];
  const miss = over - X.free;
  return ['bad', 'Meglio di no', `${X.real.holiday + X.real.annual >= miss ? `Toglieresti ${eur(miss)} a Vacanze e Spese annuali.` : 'Intaccheresti il cuscinetto del conto corrente.'}${next}`];
}
// Sintesi del mese
function status(P, tot, end) {
  return tot > P.pie + 1 ? { cls: 'bad', title: 'Stai sforando' } : end !== null && end > P.pie + 1 ? { cls: 'warn', title: 'Un po\' veloce' } : { cls: 'ok', title: 'Sei in linea' };
}
let ask = { amount: '', id: null };
function bindAfford() {
  const f = $('#af'); if (!f) return;
  const run = () => {
    const v = num($('#aa').value), o = $('#ar'); ask = { amount: $('#aa').value, id: $('#ac').value, open: true };
    if (!Number.isFinite(v) || v <= 0) { o.innerHTML = '<span class="bad">Scrivi quanto costa, per esempio 120.</span>'; return; }
    const [k, title, text] = afford(v, $('#ac').value); o.innerHTML = `<b class="${k}">${title}</b><div class="mut">${esc(text)}</div>`;
  };
  $('#ag').onclick = run; $('#aa').onkeydown = e => { if (e.key === 'Enter') run(); };
  f.ontoggle = () => { ask.open = f.open; };
}
let showMoves = true, showOut = false;
// Quanto pesa ogni categoria di Actual dentro una fetta; con una sola categoria non c'e' niente da dividere
const split = (s, spent) => s.cats.length < 2 ? [] : s.cats.map(c => [c, spent[c] || 0]).filter(x => Math.abs(x[1]) >= 0.5).sort((x, y) => y[1] - x[1]);
function drawMonth() {
  const c = data.config, all = months(); if (!all.includes(month)) month = all[all.length - 1];
  const i = all.indexOf(month), now = month === today().slice(0, 7), n = daysIn(month), d = now ? +today().slice(8) : n, p = d / n;
  const spent = spentIn(month), P = plan(month);
  const S = c.slices.map(s => {
    const b = budgetOf(s, month), v = Math.max(0, total(spent, s.cats)), raw = b ? v / b : v ? 2 : 0;
    const q = raw > 1 && v < b + 1 ? 1 : raw; // sotto l'euro non e' uno sforamento
    return { ...s, b, v, q, st: q > 1 ? 'over' : now && q > p * 1.08 ? 'fast' : 'ok' };
  });
  if (sel >= S.length) sel = -1;
  const tot = sum(S, x => x.v), rem = n - d + 1, sized = S.map((s, k) => ({ ...s, k })).filter(s => s.b > 0);
  let a = -Math.PI / 2, base = '', fill = '';
  sized.forEach(s => {
    const e = a + s.b / P.pie * TAU, col = esc(colorOf(s)), r1 = s.q > 1 ? R + 11 : Math.sqrt(R0 * R0 + s.q * (R * R - R0 * R0)), off = sel >= 0 && sel !== s.k;
    base += `<path data-k="${s.k}" d="${ring(R, a, e)}" fill="${col}" stroke="${col}" opacity=".2"/>`;
    if (s.q > 0.004) fill += `<path data-k="${s.k}" d="${ring(+r1.toFixed(1), a, e)}" fill="${col}" stroke="${col}" opacity="${off ? 0.4 : 1}"/>`;
    a = e;
  });
  const fc = x => now && d >= 3 ? forecast(x, x.b, x.v, d, n) : null, end = now && d >= 3 ? sum(S, x => fc(x)) : null;
  const stat = status(P, tot, end), k = streak(), s = S[sel];
  const midOf = (left, name) => left < -1 ? [eur(-left), name ? 'di troppo' : 'oltre il budget'] : now ? [eur(left / rem), 'al giorno'] : [eur(left), 'avanzati'];
  const mid = s ? midOf(s.b - s.v, s.name) : midOf(P.pie - tot);
  const order = S.map((x, j) => ({ ...x, j })).sort((x, y) => (y.b ? y.v / y.b : 9) - (x.b ? x.v / x.b : 9)), shown = showAll ? order : order.slice(0, 3);
  const tag = { over: ['bad', ''], fast: ['warn', 'corre un po\''], ok: ['', ''] };
  const extra = Object.entries(spent).filter(([name, v]) => v > 0 && !known().has(name));
  const h = data.history.months.find(m => m.month === month), un = h && h.uncategorized;
  const line = (t, v) => `<div class="row"><span class="n">${esc(t)}</span><span class="mut">${v}</span></div>`;
  const moves = data.movements && data.movements.month === month ? data.movements.list : null;
  const cents = v => (v < 0 ? '+' : '') + Math.abs(v).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
  const listOf = cats => moves ? moves.filter(t => cats.includes(t.category)).map(t => `<div class="row"><span class="mut" style="width:52px">${+t.date.slice(8)}/${+t.date.slice(5, 7)}</span><span class="n">${esc(t.name)}</span><span class="${t.amount < 0 ? 'ok' : ''}">${cents(t.amount)}</span></div>`).join('') || '<p class="mut">Nessun movimento.</p>' : '';
  const fold = (t, v, cats) => moves ? `<details class="row"><summary><span class="n">${esc(t)}</span><span class="mut">${v} ›</span></summary>${listOf(cats)}</details>` : line(t, v);
  const A = putAside(month);
  const before = today().slice(0, 7) < c.start;
  $('#app').innerHTML = `<div class="top"><button class="arrow" id="prev" aria-label="Mese prima" ${i ? '' : 'disabled'}>‹</button><span>${label(month)}${now ? `, giorno ${d}` : ''}</span><button class="arrow" id="next" aria-label="Mese dopo" ${i < all.length - 1 ? '' : 'disabled'}>›</button></div>
<h1 class="${now ? stat.cls : tot > P.pie + 1 ? 'bad' : 'ok'}" style="text-align:center">${now ? stat.title : tot > P.pie + 1 ? 'Fuori budget' : 'Mese centrato'}</h1>
<div class="pie ${grown ? '' : 'grow'}"><svg viewBox="0 0 330 330" stroke-width="7" stroke-linejoin="round" role="img" aria-label="Torta dei budget: spesi ${eur(tot)} su ${eur(P.pie)}">${base}<g class="fill">${fill}</g></svg><button class="mid" id="mid" aria-label="${s ? 'Torna al totale' : 'Totale del mese'}"><b style="${mid[0].length > 7 ? 'font-size:28px' : ''}">${mid[0]}</b><span>${mid[1]}</span></button></div>
<div style="display:flex;justify-content:space-between;margin-top:14px"><span>${eur(tot)} spesi</span><span class="mut" style="font-size:16px">${!now || tot > P.pie ? `su ${eur(P.pie)}` : `${eur(P.pie - tot)} rimasti`}</span></div>
<div class="bar"><i style="width:${Math.min(100, P.pie ? tot / P.pie * 100 : 0)}%;background:${tot > P.pie + 1 ? 'var(--bad)' : 'var(--ink)'}"></i>${now ? `<u style="left:${(p * 100).toFixed(1)}%"></u>` : ''}</div>
${end !== null && d < n && tot <= P.pie + 1 ? `<div class="mut">Di questo passo chiudi a circa ${eur(end)}</div>` : ''}
${s ? `<div class="card" aria-live="polite"><div style="display:flex;justify-content:space-between;font-weight:600;font-size:18px"><span>${esc(s.name)}</span><span>${eur(s.v)} su ${eur(s.b)}</span></div>${fc(s) !== null && d < n && s.st !== 'over' ? `<div class="mut">Di questo passo chiudi a circa ${eur(fc(s))}</div>` : ''}${split(s, spent).length ? `<div id="sp" style="margin-top:8px">${split(s, spent).map(([c, v]) => fold(c, eur(v), [c])).join('')}</div>` : moves ? `<details ${showMoves ? 'open' : ''} id="mv"><summary class="mut">Movimenti ›</summary>${listOf(s.cats)}</details>` : ''}</div>` : ''}
<div class="card" style="padding:6px 18px"><div class="row mut" style="min-height:36px"><span class="n">${now ? 'Quanto ti resta' : 'Quanto è avanzato'}</span></div>${shown.map(x => `<button class="row ${x.j === sel ? 'sel' : ''}" data-k="${x.j}" aria-pressed="${x.j === sel}"><span class="dot" style="background:${esc(colorOf(x))}"></span><span class="n">${esc(x.name)}${moves || split(x, spent).length ? ' <span class="mut go">›</span>' : ''}</span><span class="${tag[x.st][0]}" style="font-size:15px">${tag[x.st][1]}</span><b class="v ${x.st === 'over' ? 'bad' : ''}">${eur(x.b - x.v)}</b></button>`).join('')}<button class="row link" id="all" style="justify-content:center">${showAll ? 'Mostra meno' : `Vedi tutte e ${S.length}`}</button></div>
${now ? `<details class="card" id="af" ${ask.open ? 'open' : ''}><summary>Posso permettermelo?<span>›</span></summary><label class="mut" for="aa">Quanto costa</label><input id="aa" type="text" inputmode="decimal" placeholder="120" value="${esc(ask.amount)}"><label class="mut" for="ac" style="display:block;margin-top:10px">Di che tipo è</label><select id="ac">${c.slices.map((x, j) => `<option value="${esc(x.id)}" ${(ask.id || c.slices[Math.max(0, sel)].id) === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}<option value="holiday" ${ask.id === 'holiday' ? 'selected' : ''}>Vacanze</option></select><div class="btns"><button class="btn pri" id="ag">Vediamo</button></div><div id="ar" aria-live="polite" style="margin-top:10px"></div></details>` : ''}
${now ? tripCard() : ''}
${now ? levelCard(pots()) : ''}${missionCard(month, d, n)}
${now && before ? '' : now ? `<div class="two"><div class="card"><div class="mut">Mesi centrati</div><div class="big">${before ? '–' : `${k} di fila`}</div></div><div class="card"><div class="mut">Badge vinti</div><div class="big">${before ? '–' : badges()}</div></div></div>` : `<div class="card"><div class="mut">Entrate di ${label(month).split(' ')[0].toLowerCase()}: ${eur(A.parts[0][1])}. ${A.amount < 0 ? 'Ti sono mancati' : 'Ti sono avanzati'}</div><div class="big ${A.amount < 0 ? 'bad' : 'ok'}">${eur(Math.abs(A.amount))}</div><details><summary class="mut">Come lo calcolo ›</summary>${A.parts.map(([t, v]) => line(t, eur(v))).join('')}</details></div>`}
<details class="card" id="out" style="padding:6px 18px" ${showOut ? 'open' : ''}><summary><span class="n">Fuori dalla torta</span><span class="mut">›</span></summary>${fold('Spese fisse', `${eur(total(spent, c.fixedCats))} / ${eur(c.fixed)}`, c.fixedCats)}${fold('Spese annuali', eur(total(spent, c.annualCats)), c.annualCats)}${fold('Vacanze', eur(total(spent, c.holidayCats)), c.holidayCats)}${fold(c.investLabel || 'Investimenti', eur(total(spent, c.investCats)), c.investCats)}${extra.map(([t, v]) => fold(t + ' (non nel piano)', eur(v), [t])).join('')}</details>
${un && un.count ? `<p class="warn">${un.count} ${un.count === 1 ? 'movimento' : 'movimenti'} senza categoria (${eur(un.total)}): qui non si vedono.</p>` : ''}
<p class="mut" style="text-align:center">Dati del ${new Date(data.history.updatedAt).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>`;
  if (now) $('#app').insertAdjacentHTML('afterbegin', staleCard());
  bindAfford(); grown = true;
  $('#out').ontoggle = e => { if (e.target.id === 'out') showOut = e.target.open; };
  $('#mid').onclick = () => { sel = -1; draw(); };
  $('#all').onclick = () => { showAll = !showAll; draw(); };
  if ($('#mv')) $('#mv').ontoggle = e => { showMoves = e.target.open; };
  $('#prev').onclick = () => { month = all[i - 1]; sel = -1; draw(); };
  $('#next').onclick = () => { month = all[i + 1]; sel = -1; draw(); };
  $('#app').querySelectorAll('[data-k]').forEach(b => b.addEventListener('click', () => { sel = sel === +b.dataset.k ? -1 : +b.dataset.k; draw(); }));
}

const CUSHION = 1000;
// Salvadanai calcolati dai dati: quote maturate meno spese vere, poi verifica col saldo del conto
function pots() {
  const c = data.config, P = plan(), base = c.jars || {}, m = today().slice(0, 7);
  const h = data.history.months.find(x => x.month === m), spent = spentIn(m);
  const got = sum((h ? h.income : []).filter(x => x.name !== 'Starting Balances'), x => x.amount);
  const paid = got >= P.income * 0.6; // lo stipendio del mese e' arrivato: finanzia il mese dopo
  const idx = x => +x.slice(0, 4) * 12 + +x.slice(5), last = idx(m) + (paid ? 1 : 0), n = Math.max(0, last - idx(c.start) + 1);
  const from = data.history.months.map(x => x.month).filter(x => x >= c.start);
  const used = cats => sum(from, x => total(spentIn(x), cats));
  // La quota della tredicesima entra quando arriva lo stipendio di dicembre
  const bonus = Math.max(0, Math.floor((last - idx(c.start)) / 12)) * c.holidayBonus;
  const quota = f => sum(Array.from({ length: n }, (_, i) => { const x = idx(c.start) + i - 1; return `${Math.floor(x / 12)}-${String(x % 12 + 1).padStart(2, '0')}`; }), f); // ogni mese con la quota che aveva
  const want = {
    holiday: Math.max(0, (base.holiday || 0) + quota(k => plan(k).holiday) + bonus - used(c.holidayCats) + (adj.holiday || 0)),
    annual: Math.max(0, (base.annual || 0) + quota(annualOf) - used(c.annualCats) + (adj.annual || 0)),
  };
  const emergency = (base.emergency || 0) + sum(data.history.months, x => total(spentIn(x.month), c.depositCats || [])) + (adj.emergency || 0);
  const month = c.fixed + P.pie + c.invest;
  const rest = Math.max(0, c.fixed - total(spent, c.fixedCats)) + Math.max(0, c.invest - total(spent, c.investCats)) + sum(c.slices, s => Math.max(0, budgetOf(s) - Math.max(0, total(spent, s.cats))));
  const living = rest + (paid ? month : 0);
  if (!data.account) return { want, real: want, emergency, living, paid, balance: null };
  // Se i soldi non bastano si toglie in quest'ordine: quota da spostare, Vacanze, Annuali, cuscinetto
  let left = data.account.balance - living - CUSHION;
  const free = Math.max(0, left - want.holiday - want.annual);
  let lack = Math.max(0, want.holiday + want.annual - left);
  const cut = k => { const x = Math.min(want[k], lack); lack -= x; return want[k] - x; };
  const real = { holiday: cut('holiday'), annual: cut('annual') };
  return { want, real, emergency, living, paid, balance: data.account.balance, free, cushion: CUSHION - Math.min(CUSHION, lack), lack: Math.max(0, lack - CUSHION) };
}
function yearlyList() {
  const now = +today().slice(5, 7), wait = x => x.month ? (x.month - now + 12) % 12 : 99;
  const rows = (yearly || []).slice().sort((a, b) => wait(a) - wait(b));
  return `<details ${rows.length ? '' : 'open'}><summary class="mut">Scadenze ›</summary>${rows.map(x => `<div class="row"><span class="mut" style="width:34px">${x.month ? MONTHS[x.month - 1] : '–'}</span><span class="n">${esc(x.name)}</span><span>${eur(x.amount)}</span></div>`).join('')}<button class="btn" id="yed" style="margin-top:10px;width:100%">${rows.length ? 'Modifica elenco' : 'Inserisci le spese annuali'}</button><div id="yf" style="margin-top:10px"></div></details>`;
}
const JAR = { live: '#4c9dff', holiday: '#ff7a4d', annual: '#ff86b8', cushion: '#9b87ff', free: '#74e39a' };
function moveCard(X) {
  const parts = [['Fino allo stipendio', X.balance - X.free - X.real.holiday - X.real.annual - X.cushion, JAR.live], ['Vacanze', X.real.holiday, JAR.holiday], ['Spese annuali', X.real.annual, JAR.annual], ['Cuscinetto', X.cushion, JAR.cushion], ['Da spostare', X.free, JAR.free]];
  const note = X.lack >= 1 ? `<span class="bad">Sul conto mancano ${eur(X.lack)} per arrivare al prossimo stipendio.</span>` : X.free >= 1 ? '' : 'Niente per ora: quello che c\'è sul conto serve';
  return `<div class="mut" style="margin-top:14px">Adesso puoi spostare sul deposito</div><div class="hero ${X.free >= 1 ? 'ok' : ''}">${eur(X.free)}</div><div class="mut">${note}</div>
<div class="card"><div class="mut">Come è diviso il conto corrente</div><div class="seg" aria-hidden="true">${parts.filter(x => x[1] >= 1).map(x => `<i style="flex:${x[1].toFixed(0)};background:${x[2]}"></i>`).join('')}</div>${parts.map(([t, v, col], i) => `<div class="row" ${i ? '' : 'style="border-top:0"'}><span class="dot" style="background:${col}"></span><span class="n">${t}</span><b class="v">${eur(v)}</b></div>`).join('')}<div class="row"><span class="n mut">Saldo letto da Actual</span><b class="v">${eur(X.balance)}</b></div></div>`;
}
function drawJars() {
  const c = data.config, P = plan(), X = pots();
  const L = level(X);
  const short = k => X.want[k] - X.real[k] >= 1 ? `<div class="bad">Dovrebbero essere ${eur(X.want[k])}: ne mancano ${eur(X.want[k] - X.real[k])}</div>` : '';
  const card = (k, t, v, g, col, sub) => `<div class="card"><div style="display:flex;justify-content:space-between"><b style="font-weight:600">${t}</b><span class="mut">obiettivo ${eur(g)}</span></div><div class="big">${eur(v)}</div><div class="bar"><i style="width:${Math.max(0, Math.min(100, g ? v / g * 100 : 0))}%;background:${col}"></i></div>${sub}<button class="link" data-set="${k}">Correggi a mano</button><div id="f-${k}"></div></div>`;
  const top = X.balance === null ? '<div class="card"><p class="mut">Il saldo del conto arriva col prossimo aggiornamento dei dati.</p></div>' : moveCard(X);
  $('#app').innerHTML = `<h1>Salvadanai</h1>${top}
<div class="card"><div style="display:flex;gap:14px;align-items:center"><div class="lv"><span>LIV</span><b>${L.n}</b></div><div style="flex:1"><div class="mut">Fondo emergenze</div><div class="big">${eur(X.emergency)}</div></div></div>${blocks(L.pct)}<div class="mut">${L.next ? `Livello ${L.n + 1} a ${eur(L.goal)}. ` : 'Livello massimo. '}Copre ${(X.emergency / L.month).toLocaleString('it-IT', { maximumFractionDigits: 1 })} mesi di vita normale (${eur(L.month)} l'uno).</div>${(c.depositCats || []).length ? '' : '<div class="warn">In Actual crea la categoria "Fondo emergenze" e usala per i bonifici al deposito: così salgono da soli.</div>'}<button class="link" data-set="emergency">Correggi a mano</button><div id="f-emergency"></div></div>
${card('holiday', 'Vacanze', X.real.holiday, P.holiday * 12 + c.holidayBonus, JAR.holiday, short('holiday') + `<div class="mut">+${eur(P.holiday)} a ogni stipendio, meno quello che spendi in Vacanze</div>`)}
${card('annual', 'Spese annuali', X.real.annual, yearly && yearly.length ? sum(yearly, x => x.amount) : c.annual * 12, JAR.annual, short('annual') + `<div class="mut">+${eur(annualOf())} a ogni stipendio, meno quello che paghi</div>${yearlyList()}`)}`;
  $('#yed').onclick = () => {
    $('#yf').innerHTML = `<label class="mut" for="yt">Una spesa per riga: nome, importo, mese</label><textarea id="yt" rows="8" placeholder="Bollo 200 maggio">${esc((yearly || []).map(x => `${x.name} ${String(x.amount).replace('.', ',')}${x.month ? ' ' + MONTHS[x.month - 1] : ''}`).join('\n'))}</textarea><p class="bad" id="ye" aria-live="polite" style="margin:4px 0"></p><button class="btn pri" id="ys">Salva elenco</button>`;
    $('#ys').onclick = () => { try { yearly = parseYearly($('#yt').value); save('yearly', yearly); touch('yearly', yearly); draw(); } catch (e) { $('#ye').textContent = `Non capisco questa riga: ${e.message}`; } };
  };
  $('#app').querySelectorAll('[data-set]').forEach(b => b.onclick = () => {
    const k = b.dataset.set, f = $('#f-' + k), cur = k === 'emergency' ? X.emergency : X.want[k];
    f.innerHTML = `<label class="mut" for="v-${k}">Quanto dovrebbe esserci adesso?</label><input id="v-${k}" type="text" inputmode="decimal" value="${cur.toFixed(2).replace('.', ',')}"><p class="bad" aria-live="polite" style="margin:4px 0"></p><button class="btn pri">Salva</button>`;
    f.querySelector('button').onclick = () => {
      const v = num(f.querySelector('input').value);
      if (!Number.isFinite(v) || v < 0) { f.querySelector('p').textContent = 'Scrivi una cifra, per esempio 1500.'; return; }
      adj[k] = (adj[k] || 0) + v - cur; save('adj', adj); touch('adj.' + k, adj[k]); draw();
    };
  });
}

function drawBudget() {
  const c = data.config;
  const slider = (id, name, v, max, sub, col, step = 10) => `<div style="padding:8px 0"><div style="display:flex;align-items:center;gap:8px">${col ? `<span class="dot" style="background:${esc(col)}"></span>` : ''}<label style="flex:1;font-size:17px" for="r-${id}">${esc(name)}</label><b id="o-${id}">${eur(v)}</b></div><input type="range" id="r-${id}" data-id="${id}" min="0" max="${max}" step="${step}" value="${v}" style="--c:${esc(col || 'var(--ink)')};--p:${v / max * 100}%"><div class="mut">${sub}</div></div>`;
  const P = plan();
  $('#app').innerHTML = `<h1>Budget</h1><div class="card" style="position:sticky;top:calc(env(safe-area-inset-top) + 6px);z-index:1;border:1px solid var(--line);background:var(--soft)" aria-live="polite"><div class="mut">Alle emergenze ogni mese</div><div class="hero" id="rest" style="font-size:42px"></div><div class="mut" id="tot"></div></div>
<div class="card">${c.slices.map(s => slider(s.id, s.name, budgetOf(s), Math.max(500, s.typical * 2), `di solito spendi ${eur(s.typical)}`, colorOf(s))).join('')}</div>
<div class="card">${slider('holiday', 'Vacanze', P.holiday, 800, `più ${eur(c.holidayBonus)} dalla tredicesima`, JAR.holiday)}${slider('income', 'Entrate del mese', P.income, 6000, 'senza tredicesima ed extra', '', 50)}
<div class="row"><span class="n">Spese fisse</span><span class="mut">${eur(c.fixed)}</span></div><div class="row"><span class="n">Spese annuali</span><span class="mut">${eur(annualOf())}</span></div><div class="row"><span class="n">${esc(c.investLabel || 'Investimenti')}</span><span class="mut">${eur(c.invest)}</span></div></div>
<div class="btns"><button class="btn" id="reset">Torna al piano iniziale</button><button class="btn" id="token">Token e chiave</button></div><p class="${syncErr ? 'warn' : 'mut'}" id="sy" aria-live="polite">${esc(syncText())}</p>${load('key', null) ? '<div class="btns"><button class="btn" id="kcp">Copia la chiave dei dati</button></div><p class="mut" id="kcm" aria-live="polite"></p>' : ''}`;
  const upd = () => {
    const q = plan(); $('#rest').textContent = eur(q.rest); $('#rest').className = 'hero ' + (q.rest < 0 ? 'bad' : '');
    $('#tot').textContent = q.rest < 0 ? 'Così spendi più di quanto entra' : `Con ${data.config.investLabel || 'gli investimenti'} risparmi ${eur(q.rest + c.invest)}, il ${Math.round((q.rest + c.invest) / q.income * 100)}%`;
  };
  $('#app').querySelectorAll('input').forEach(r => r.oninput = () => { edits[r.dataset.id] = +r.value; r.style.setProperty('--p', r.value / r.max * 100 + '%'); $('#o-' + r.dataset.id).textContent = eur(+r.value); save('edits', edits); touch('edits.' + r.dataset.id, +r.value); upd(); });
  $('#reset').onclick = () => { Object.keys(edits).forEach(k => touch('edits.' + k, null)); edits = {}; save('edits', edits); draw(); };
  $('#token').onclick = () => setup();
  if ($('#kcp')) $('#kcp').onclick = async () => {
    try { await navigator.clipboard.writeText(load('key', '')); $('#kcm').textContent = 'Copiata. Salvala nell\'app Password e non mandarla in chat.'; }
    catch { $('#kcm').innerHTML = `<input type="text" readonly aria-label="Chiave" value="${esc(load('key', ''))}">`; $('#kcm input').select(); }
  };
  upd();
}

// ---------- PC ----------
// Layout da PC: riusa le schermate del telefono e ne dispone le schede su tre colonne.
// Sotto i 1000 px non fa nulla, quindi sul telefono l'app resta identica.
const wideMq = matchMedia('(min-width:1000px)');
const drawPhone = draw;
let query = '';
draw = function () {
  if (locking || (isPC && !mem)) return;                   // bloccata: non si disegna niente
  if (wideMq.matches) drawWide(); else drawPhone();
  if (!mem) return;
  $('#nav').insertAdjacentHTML('afterbegin', '<button id="lock">Blocca</button>');
  $('#lock').onclick = () => lock();
  if ($('#token')) { $('#token').insertAdjacentHTML('afterend', '<button class="btn" id="chpw">Cambia password</button>'); $('#chpw').onclick = () => lockScreen('change'); }
};
function drawWide() {
  if (view === 'jars') view = 'mese';
  showAll = true;
  const app = $('#app'), box = (cls, nodes) => { const x = document.createElement('div'); x.className = cls; x.append(...nodes.filter(Boolean)); return x; };
  const oldScroll = $('.mvl') ? $('.mvl').scrollTop : 0, oldSel = draw.sel, oldMonth = draw.month;
  const title = document.createElement('h1'); title.textContent = 'Budget';
  drawPhone();
  if (view === 'budget') {
    const k = [...app.children].filter(x => x.tagName !== 'H1'), cards = k.filter(x => x.classList.contains('card'));
    const slices = cards.find(x => x.querySelector('#r-' + CSS.escape(data.config.slices[0].id)));
    app.replaceChildren(box('hd', [title]), box('plan', [box('', k.filter(x => x !== slices)), slices]));
    return;
  }
  const M = [...app.children], pick = f => { const i = M.findIndex(f); return i < 0 ? null : M.splice(i, 1)[0]; };
  const top = pick(x => x.matches('.top')), list = pick(x => x.querySelector('#all')), out = pick(x => x.id === 'out');
  pick(x => x.querySelector('.lv'));                       // il fondo emergenze e' gia' nella colonna dei salvadanai
  const one = pick(x => x.querySelector('#mv,#sp') || (x.matches('.card[aria-live]')));
  M.filter(x => x.matches('.mut') && x.previousElementSibling && x.previousElementSibling.matches('.bar')).forEach(x => x.classList.add('fc'));
  list.classList.add('cats'); const head = list.firstElementChild; head.remove();
  const date = pick(x => x.tagName === 'P' && x.textContent.startsWith('Dati del'));
  if (date) title.insertAdjacentHTML('beforeend', `<span class="mut">${esc(date.textContent)}</span>`);
  drawJars();
  const J = [...app.children].filter(x => x.tagName !== 'H1');
  joinJars(J);
  const mv = movesCard(one);
  app.replaceChildren(box('hd', [title, top]), box('cols', [box('colL', M), box('colC', [list, mv, out]), box('colR', J)]));
  if (oldSel === sel && oldMonth === month) $('.mvl').scrollTop = oldScroll;
  draw.sel = sel; draw.month = month;
}
// Vacanze e Spese annuali diventano righe apribili dentro la divisione del conto
const jarOpen = {};
function joinJars(J) {
  const conto = J.find(x => x.querySelector('.seg'));
  if (!conto) return;                                      // senza saldo restano le schede normali
  for (const [k, name] of [['holiday', 'Vacanze'], ['annual', 'Spese annuali']]) {
    const i = J.findIndex(x => x.querySelector(`[data-set="${k}"]`)), card = J.splice(i, 1)[0];
    const row = [...conto.querySelectorAll('.row')].find(r => r.querySelector('.n').textContent === name);
    const el = document.createElement('details'), top = document.createElement('summary');
    const goal = card.querySelector('.mut').textContent, lack = card.querySelector('.bad');
    top.append(...row.childNodes); top.querySelector('.n').insertAdjacentHTML('beforeend', ' <span class="mut">›</span>');
    if (lack) top.querySelector('.v').classList.add('bad');
    card.querySelector('.big').remove(); card.firstElementChild.outerHTML = `<div class="mut">${esc(goal[0].toUpperCase() + goal.slice(1))}</div>`;
    const body = document.createElement('div'); body.className = 'jar'; body.append(...card.childNodes);
    el.className = 'row'; el.open = !!jarOpen[k]; el.append(top, body);
    el.addEventListener('toggle', e => { if (e.target === el) jarOpen[k] = el.open; });
    row.replaceWith(el);
  }
}
// Tutti i movimenti del mese, oppure solo quelli della fetta scelta, con ricerca
function movesCard(one) {
  const el = document.createElement('div'), s = data.config.slices[sel]; el.className = 'card mv';
  const mine = data.movements && data.movements.month === month ? data.movements.list : null;
  const parts = s ? split(s, spentIn(month)) : []; let only = null;
  const sub = one && one.querySelector(':scope>.mut'), sum1 = one && one.querySelector('div>span:last-child');
  el.innerHTML = `<div class="mvh"><div><b>${s ? esc(s.name) : 'Movimenti'}</b> <span class="mut">${s ? sum1.textContent : ''}</span>${sub ? `<div class="mut">${esc(sub.textContent)}</div>` : ''}</div>${s ? '<button class="btn" id="mvx">Mostra tutti</button>' : ''}${mine ? `<input type="text" id="mvq" placeholder="Cerca" aria-label="Cerca nei movimenti" value="${esc(query)}">` : ''}</div>${parts.length ? `<div class="chips">${parts.map(([c, v], i) => mine ? `<button data-c="${i}" aria-pressed="false">${esc(c)} <b>${eur(v)}</b></button>` : `<span>${esc(c)} <b>${eur(v)}</b></span>`).join('')}</div>` : ''}<div class="mvl" tabindex="0" role="region" aria-label="Elenco movimenti"></div>`;
  const L = el.querySelector('.mvl'), money = v => (v < 0 ? '+' : '') + Math.abs(v).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
  const fill = () => {
    if (!mine) { L.innerHTML = '<p class="mut">I singoli movimenti ci sono solo per il mese in corso.</p>'; return; }
    const q = query.trim().toLowerCase(), rows = mine.filter(t => (!s || s.cats.includes(t.category)) && (!only || t.category === only) && (!q || (t.name + ' ' + t.category).toLowerCase().includes(q)));
    L.innerHTML = rows.map(t => { const z = data.config.slices.find(x => x.cats.includes(t.category)); return `<div class="row"><span class="mut d">${+t.date.slice(8)}/${+t.date.slice(5, 7)}</span><span class="n">${esc(t.name)}</span><span class="mut c"><span class="dot" style="background:${z ? esc(colorOf(z)) : 'var(--line)'}"></span>${esc(t.category)}</span><span class="v ${t.amount < 0 ? 'ok' : ''}">${money(t.amount)}</span></div>`; }).join('') || '<p class="mut">Nessun movimento.</p>';
  };
  fill();
  if (mine) el.querySelector('#mvq').oninput = e => { query = e.target.value; fill(); };
  el.querySelectorAll('.chips button').forEach(b => b.onclick = () => {
    const c = parts[+b.dataset.c][0]; only = only === c ? null : c; fill(); L.scrollTop = 0;
    el.querySelectorAll('.chips button').forEach(x => x.setAttribute('aria-pressed', x === b && only !== null));
  });
  if (s) el.querySelector('#mvx').onclick = () => { sel = -1; draw(); };
  return el;
}
wideMq.addEventListener('change', () => { if (data && !$('#nav').hidden) { showAll = false; draw(); } });

if ('serviceWorker' in navigator) {
  // Quando esce una versione nuova l'app si ricarica da sola
  const had = !!navigator.serviceWorker.controller;
  let done = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !done) { done = true; location.reload(); } });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); })).catch(() => {});
}
document.addEventListener('visibilitychange', () => { if (document.hidden) { if (syncTimer) syncNow(); } else if (load('token', null) && data) { if (view === 'mese') refresh(); else syncNow(); } });
boot();
