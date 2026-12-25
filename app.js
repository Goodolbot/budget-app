'use strict';
// Solo codice: dati e piano arrivano dal repo privato, il token resta sul telefono.
const API = 'https://api.github.com/repos/Goodolbot/actual-widget/contents/data/';
const $ = s => document.querySelector(s);
const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem('budget.' + k)); return v == null ? d : v; } catch { return d; } };
const save = (k, v) => localStorage.setItem('budget.' + k, JSON.stringify(v));
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const eur = n => (n < -0.5 ? '−' : '') + Math.abs(Math.round(n)).toLocaleString('it-IT', { useGrouping: 'always' }) + ' €';
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);

let data = load('data', null), view = 'mese', sel = 0, month = null, note = '';
let edits = load('edits', {}), jars = load('jars', null);

async function getFile(name, token) {
  const r = await fetch(API + name, { cache: 'no-store', headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github.raw+json' } });
  if (!r.ok) throw Object.assign(new Error(name), { status: r.status });
  return r.json();
}
async function refresh() {
  const token = load('token', null);
  if (!token) return setup();
  try {
    const [config, history, now] = await Promise.all([getFile('app-config.json', token), getFile('history.json', token), getFile('categories.json', token).catch(() => null)]);
    data = { config, history, now }; save('data', data); note = '';
  } catch (e) {
    if (e.status === 401) return setup('Token scaduto o sbagliato: inseriscine uno nuovo.');
    if (e.status === 403 || e.status === 404) note = 'GitHub non dà accesso a ' + e.message + ': controlla i permessi del token.';
    else note = 'Sei offline: vedi gli ultimi dati salvati.';
    if (!data) return setup(note);
  }
  draw();
}

// ---------- Calcoli ----------
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const daysIn = m => new Date(+m.slice(0, 4), +m.slice(5), 0).getDate();
const label = m => { const t = new Date(+m.slice(0, 4), m.slice(5) - 1, 1).toLocaleDateString('it-IT', { month: 'long', year: 'numeric' }); return t[0].toUpperCase() + t.slice(1); };
const budgetOf = s => edits[s.id] ?? s.budget;
function plan() {
  const c = data.config, pie = sum(c.slices, budgetOf), holiday = edits.holiday ?? c.holiday, income = edits.income ?? c.income;
  return { pie, holiday, income, rest: income - c.fixed - c.annual - c.invest - holiday - pie };
}
function months() {
  const list = data.history.months.map(m => m.month).filter(m => m >= data.config.firstMonth), t = today().slice(0, 7);
  return list.includes(t) ? list : [...list, t];
}
function spentIn(m) {
  const h = data.history.months.find(x => x.month === m), out = {};
  for (const e of h ? h.expenses : []) out[e.name] = (out[e.name] || 0) + e.spent;
  const n = data.now;
  // Il file del widget e' piu' fresco, ma perde il segno dei rimborsi: in quel caso resta lo storico
  if (n && n.month === m && Date.parse(n.updatedAt) > Date.parse(data.history.updatedAt))
    for (const c of n.categories) if (!(out[c.name] < 0)) out[c.name] = c.spent;
  return out;
}
const total = (spent, cats) => sum(cats, c => spent[c] || 0);
function streak() {
  const t = today().slice(0, 7), closed = months().filter(m => m >= data.config.start && m < t).reverse();
  let n = 0;
  for (const m of closed) { const s = spentIn(m); if (sum(data.config.slices, x => Math.max(0, total(s, x.cats))) > plan().pie) break; n++; }
  return n;
}

// ---------- Schermate ----------
function setup(msg) {
  $('#nav').hidden = true;
  $('#app').innerHTML = `<h1>Budget</h1><div class="card"><p>Incolla il token GitHub. Resta solo su questo telefono.</p>
<label class="mut" for="tok">Token</label><input id="tok" type="password" autocomplete="off" placeholder="github_pat_...">
<p id="err" class="bad" aria-live="polite">${esc(msg || '')}</p><div class="btns"><button class="btn pri" id="go">Entra</button></div></div>`;
  $('#go').onclick = () => {
    const t = $('#tok').value.trim();
    if (!t) { $('#err').textContent = 'Manca il token.'; return; }
    save('token', t); $('#err').textContent = 'Carico...'; refresh();
  };
}
function draw() {
  if (!jars) jars = { annual: 0, holiday: 0, emergency: 0, ...data.config.jars };
  $('#nav').hidden = false;
  $('#nav').innerHTML = [['mese', 'Mese'], ['jars', 'Salvadanai'], ['budget', 'Budget']].map(([k, t]) => `<button data-v="${k}" aria-pressed="${view === k}">${t}</button>`).join('');
  $('#nav').querySelectorAll('button').forEach(b => b.onclick = () => { view = b.dataset.v; draw(); scrollTo(0, 0); });
  ({ mese: drawMonth, jars: drawJars, budget: drawBudget })[view]();
  if (note) $('#app').insertAdjacentHTML('afterbegin', `<p class="warn">${esc(note)}</p>`);
}

const CX = 170, CY = 145, R = 124;
const pt = (r, a) => (CX + r * Math.cos(a)).toFixed(1) + ' ' + (CY + r * Math.sin(a)).toFixed(1);
const wedge = (r, a, b) => `M${CX} ${CY}L${pt(r, a)}A${r} ${r} 0 ${b - a > Math.PI ? 1 : 0} 1 ${pt(r, b)}Z`;

function tripCard() {
  const t = today(), trip = (data.config.trips || []).find(x => x.to >= t);
  if (!trip) return '';
  const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
  // Conta le spese "Vacanze" dal mese del viaggio in poi: quello gia' pagato prima resta fuori
  const ms = months().filter(m => m >= trip.from.slice(0, 7) && m <= trip.to.slice(0, 7));
  const used = sum(ms, m => Math.max(0, total(spentIn(m), data.config.holidayCats))), left = trip.budget - used;
  const on = t >= trip.from, n = days(on ? t : trip.from, trip.to) + 1;
  return `<div class="card"><div style="display:flex;justify-content:space-between"><b>✈️ ${esc(trip.name)}</b><span class="mut">${on ? `ancora ${n} ${n === 1 ? 'giorno' : 'giorni'}` : `tra ${days(t, trip.from)} giorni`}</span></div>
<div class="bar"><i style="width:${Math.min(100, used / trip.budget * 100)}%;background:#f47230"></i></div><div class="${left < 0 ? 'bad' : 'mut'}">${left < 0 ? `Sforato di ${eur(-left)}` : `${eur(left)} da spendere, ${eur(left / n)} al giorno`}</div></div>`;
}

function drawMonth() {
  const c = data.config, all = months(); if (!all.includes(month)) month = all[all.length - 1];
  const i = all.indexOf(month), now = month === today().slice(0, 7), n = daysIn(month), d = now ? +today().slice(8) : n, p = d / n;
  const spent = spentIn(month), P = plan();
  const S = c.slices.map(s => {
    const b = budgetOf(s), v = Math.max(0, total(spent, s.cats)), raw = b ? v / b : v ? 2 : 0;
    const q = raw > 1 && v < b + 1 ? 1 : raw; // sotto l'euro non e' uno sforamento
    return { ...s, b, v, q, st: q > 1 ? 'over' : now && q > p * 1.08 ? 'fast' : 'ok' };
  });
  sel = Math.min(sel, S.length - 1);
  let a = -Math.PI / 2, svg = '', top = '';
  S.forEach((s, k) => {
    const e = a + s.b / P.pie * 2 * Math.PI, over = s.q > 1, out = over ? R + 14 : R;
    const g = `<g data-k="${k}"><path d="${wedge(R, a, e)}" fill="${esc(s.color)}" fill-opacity=".2"/><path d="${wedge(over ? out : R * Math.sqrt(s.q), a, e)}" fill="${esc(s.color)}"/><path d="${wedge(out, a, e)}" fill="none" stroke="${k === sel ? 'var(--ink)' : 'var(--bg)'}" stroke-width="${k === sel ? 3 : 2}" stroke-linejoin="round"/></g>`;
    if (k === sel) top = g; else svg += g; a = e;
  });
  const W = { ok: ['✓', 'ok', 'in linea'], fast: ['▲', 'warn', 'corri troppo'], over: ['!', 'bad', 'sforato'] };
  const s = S[sel], left = s.b - s.v, rem = n - d + 1;
  const msg = s.st === 'over' ? `Sforato di ${eur(-left)}` : now ? `Ti restano ${eur(left)}: ${eur(left / rem)} al giorno` : `Avanzati ${eur(left)}`;
  const tot = sum(S, x => x.v), good = S.filter(x => x.st === 'ok').length, k = streak();
  const known = new Set([...c.slices.flatMap(x => x.cats), ...c.fixedCats, ...c.annualCats, ...c.holidayCats, ...c.investCats, ...c.ignoreCats]);
  const extra = Object.entries(spent).filter(([name, v]) => v > 0 && !known.has(name));
  const h = data.history.months.find(m => m.month === month), un = h && h.uncategorized;
  const line = (t, v) => `<div class="row"><span class="n">${esc(t)}</span><span class="mut">${v}</span></div>`;
  $('#app').innerHTML = `<div class="top"><button class="arrow" id="prev" aria-label="Mese prima" ${i ? '' : 'disabled'}>‹</button><h1>${label(month)}</h1><button class="arrow" id="next" aria-label="Mese dopo" ${i < all.length - 1 ? '' : 'disabled'}>›</button></div>
<p class="mut" style="text-align:center;margin:0">${now ? `giorno ${d} di ${n}` : 'mese chiuso'}</p>
<svg viewBox="0 0 340 290" role="img" aria-label="Torta dei budget: speso ${eur(tot)} su ${eur(P.pie)}">${svg}${top}</svg>
<div class="card" aria-live="polite"><div style="display:flex;justify-content:space-between;font-weight:650"><span>${esc(s.name)}</span><span>${eur(s.v)} su ${eur(s.b)}</span></div><div class="${W[s.st][1]}">${msg}</div></div>
<div class="card">${S.map((x, j) => `<button class="row ${j === sel ? 'sel' : ''}" data-k="${j}"><span class="dot" style="background:${esc(x.color)}"></span><span class="n">${esc(x.name)}</span><span class="mut">${eur(x.v)} / ${eur(x.b)}</span><span class="st ${W[x.st][1]}" role="img" aria-label="${W[x.st][2]}">${W[x.st][0]}</span></button>`).join('')}</div>
${now ? tripCard() : ''}
<div class="two"><div class="card"><div class="mut">Fette in linea</div><div class="big">${good} su ${S.length}</div></div>
<div class="card"><div class="mut">Mesi centrati di fila</div><div class="big">${today().slice(0, 7) < c.start ? '–' : k}</div>${today().slice(0, 7) < c.start ? `<div class="mut">si parte a ${label(c.start).split(' ')[0].toLowerCase()}</div>` : ''}</div></div>
<div class="card"><div class="mut">Fuori dalla torta</div>${line('Spese fisse', `${eur(total(spent, c.fixedCats))} / ${eur(c.fixed)}`)}${line('Spese annuali', eur(total(spent, c.annualCats)))}${line('Vacanze', eur(total(spent, c.holidayCats)))}${line(c.investLabel || 'Investimenti', eur(total(spent, c.investCats)))}${extra.map(([t, v]) => line(t + ' (non nel piano)', eur(v))).join('')}</div>
${un && un.count ? `<p class="warn">${un.count} ${un.count === 1 ? 'movimento' : 'movimenti'} senza categoria (${eur(un.total)}): qui non si vedono.</p>` : ''}
<p class="mut" style="text-align:center">Dati del ${new Date(Math.max(Date.parse(data.history.updatedAt), data.now ? Date.parse(data.now.updatedAt) : 0)).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>`;
  $('#prev').onclick = () => { month = all[i - 1]; draw(); };
  $('#next').onclick = () => { month = all[i + 1]; draw(); };
  $('#app').querySelectorAll('[data-k]').forEach(b => b.addEventListener('click', () => { sel = +b.dataset.k; draw(); }));
}

function drawJars() {
  const c = data.config, P = plan();
  const ess = c.fixed + c.annual + sum(c.slices.filter(s => s.essential), budgetOf);
  const goal = [1, 3, 6].map(x => x * ess).find(g => jars.emergency < g) || 6 * ess, lvl = [1, 3, 6].filter(x => jars.emergency >= x * ess).length;
  const J = [
    ['emergency', '🛟 Emergenze', Math.max(0, P.rest), goal, '#257de0', `Livello ${lvl} di 3 · copre ${(jars.emergency / ess).toLocaleString('it-IT', { maximumFractionDigits: 1 })} mesi`],
    ['holiday', '✈️ Vacanze', P.holiday, P.holiday * 12 + c.holidayBonus, '#f47230', `Prenoti con quello che c'è qui. Dalla tredicesima: ${eur(c.holidayBonus)}`],
    ['annual', '🧾 Spese annuali', c.annual, c.annual * 12, '#00b894', esc(c.annualNote || '')]];
  $('#app').innerHTML = `<h1>Salvadanai</h1><p class="mut">Il giorno dopo lo stipendio sposta i soldi, poi segnali qui.</p>${J.map(([k, t, m, g, col, sub]) => `<div class="card"><div style="display:flex;justify-content:space-between"><b>${t}</b><span class="mut">obiettivo ${eur(g)}</span></div><div class="big">${eur(jars[k])}</div><div class="bar"><i style="width:${Math.min(100, g ? jars[k] / g * 100 : 0)}%;background:${col}"></i></div><div class="mut">${sub}</div><div class="btns"><button class="btn pri" data-add="${k}" data-m="${m}">+ ${eur(m)}</button><button class="btn" data-set="${k}">Correggi</button></div><div id="f-${k}"></div></div>`).join('')}`;
  $('#app').querySelectorAll('[data-add]').forEach(b => b.onclick = () => { jars[b.dataset.add] += +b.dataset.m; save('jars', jars); draw(); });
  $('#app').querySelectorAll('[data-set]').forEach(b => b.onclick = () => {
    const k = b.dataset.set, f = $('#f-' + k);
    f.innerHTML = `<div style="margin-top:12px"><label class="mut" for="v-${k}">Quanto c'è adesso?</label><input id="v-${k}" type="text" inputmode="decimal" value="${String(jars[k]).replace('.', ',')}"><p class="bad" aria-live="polite" style="margin:4px 0"></p><button class="btn pri">Salva</button></div>`;
    f.querySelector('button').onclick = () => {
      let t = f.querySelector('input').value.replace(/[€\s]/g, '');
      if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.'); else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
      const v = Number(t);
      if (t === '' || !Number.isFinite(v) || v < 0) { f.querySelector('p').textContent = 'Scrivi una cifra, per esempio 1500.'; return; }
      jars[k] = v; save('jars', jars); draw();
    };
  });
}

function drawBudget() {
  const c = data.config;
  const slider = (id, name, v, max, sub, col, step = 10) => `<div style="padding:8px 0"><div style="display:flex;align-items:center;gap:8px">${col ? `<span class="dot" style="background:${esc(col)}"></span>` : ''}<label style="flex:1" for="r-${id}">${esc(name)}</label><b id="o-${id}">${eur(v)}</b></div><input type="range" id="r-${id}" data-id="${id}" min="0" max="${max}" step="${step}" value="${v}"><div class="mut">${sub}</div></div>`;
  const P = plan();
  $('#app').innerHTML = `<h1>Budget</h1><div class="card" style="position:sticky;top:env(safe-area-inset-top);z-index:1;border:1px solid var(--line)" aria-live="polite"><div class="mut">Alle emergenze ogni mese</div><div class="big" id="rest"></div><div class="mut" id="tot"></div></div>
<div class="card">${c.slices.map(s => slider(s.id, s.name, budgetOf(s), Math.max(500, s.typical * 2), `di solito spendi ${eur(s.typical)}`, s.color)).join('')}</div>
<div class="card">${slider('holiday', 'Vacanze', P.holiday, 800, `più ${eur(c.holidayBonus)} dalla tredicesima`)}${slider('income', 'Entrate del mese', P.income, 6000, 'senza tredicesima ed extra', '', 50)}
<div class="row"><span class="n">Spese fisse</span><span class="mut">${eur(c.fixed)}</span></div><div class="row"><span class="n">Spese annuali</span><span class="mut">${eur(c.annual)}</span></div><div class="row"><span class="n">${esc(c.investLabel || 'Investimenti')}</span><span class="mut">${eur(c.invest)}</span></div></div>
<div class="btns"><button class="btn" id="reset">Torna al piano iniziale</button><button class="btn" id="token">Cambia token</button></div>`;
  const upd = () => {
    const q = plan(); $('#rest').textContent = eur(q.rest); $('#rest').className = 'big ' + (q.rest < 0 ? 'bad' : '');
    $('#tot').textContent = q.rest < 0 ? 'Così spendi più di quanto entra' : `Con ${data.config.investLabel || 'gli investimenti'} risparmi ${eur(q.rest + c.invest)}, il ${Math.round((q.rest + c.invest) / q.income * 100)}%`;
  };
  $('#app').querySelectorAll('input').forEach(r => r.oninput = () => { edits[r.dataset.id] = +r.value; $('#o-' + r.dataset.id).textContent = eur(+r.value); save('edits', edits); upd(); });
  $('#reset').onclick = () => { edits = {}; save('edits', edits); draw(); };
  $('#token').onclick = () => setup();
  upd();
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
document.addEventListener('visibilitychange', () => { if (!document.hidden && load('token', null) && data && view === 'mese') refresh(); });
if (data) draw();
refresh();
