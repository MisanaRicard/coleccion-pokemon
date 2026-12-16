// Mi colección Pokémon — app web personal.
// Datos de cartas y precios: TCGdex (https://tcgdex.dev), precios de Cardmarket en EUR.
const API = 'https://api.tcgdex.net/v2';
const LANGS = {
  es: { name: 'Español', cm: 4 }, en: { name: 'Inglés', cm: 1 }, fr: { name: 'Francés', cm: 2 },
  de: { name: 'Alemán', cm: 3 }, it: { name: 'Italiano', cm: 5 }, pt: { name: 'Portugués', cm: 8 },
  ja: { name: 'Japonés', cm: 7 }, ko: { name: 'Coreano', cm: 10 },
};
const CONDS = { MT: 'Mint', NM: 'Near Mint', EX: 'Excellent', GD: 'Good', LP: 'Light Played', PL: 'Played', PO: 'Poor' };
const COND_DEFAULT = { MT: 1.1, NM: 1, EX: 0.85, GD: 0.7, LP: 0.6, PL: 0.45, PO: 0.3 };
const VARIANTS = { normal: 'Normal', reverse: 'Reverse holo', holo: 'Holo', firstEdition: 'Primera edición' };
const DAY = 864e5;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = (n) => (n == null || isNaN(n) ? '—' : n.toLocaleString('es-ES', { style: 'currency', currency: 'EUR' }));
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const uid = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
const imgUrl = (base, q = 'low') => (base ? `${base}/${q}.webp` : '');

function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 2600); }

// ---------- Almacenamiento (IndexedDB con respaldo en localStorage) ----------
const store = {
  db: null,
  async open() {
    if (this.db) return this.db;
    this.db = await new Promise((res, rej) => { const r = indexedDB.open('pkmn', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    return this.db;
  },
  async get(k) {
    try { const db = await this.open(); return await new Promise((res, rej) => { const r = db.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
    catch { try { return JSON.parse(localStorage.getItem('pkmn:' + k)); } catch { return null; } }
  },
  async set(k, v) {
    try { const db = await this.open(); await new Promise((res, rej) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); }
    catch { try { localStorage.setItem('pkmn:' + k, JSON.stringify(v)); } catch {} }
  },
};

let S = { items: [], history: [], settings: { scanLang: 'es', factors: {}, cond: { ...COND_DEFAULT } }, lastRefresh: 0, lastBackup: 0 };
const save = () => store.set('state', S);

// ---------- API ----------
const memo = new Map();
async function api(path) {
  if (memo.has(path)) return memo.get(path);
  const p = fetch(API + path).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
  memo.set(path, p); p.catch(() => memo.delete(path));
  return p;
}
const getSets = (lang) => api(`/${lang}/sets`);
const getSet = (lang, id) => api(`/${lang}/sets/${encodeURIComponent(id)}`);
const getCard = (lang, id) => api(`/${lang}/cards/${encodeURIComponent(id)}`);

function pickPricing(card) {
  const c = card?.pricing?.cardmarket;
  if (!c) return null;
  return { trend: c.trend, avg30: c.avg30, avg7: c.avg7, avg: c.avg, low: c.low, trendH: c['trend-holo'], avg30H: c['avg30-holo'], avg7H: c['avg7-holo'], lowH: c['low-holo'], idProduct: c.idProduct, updated: c.updated };
}

function itemFromCard(card, lang) {
  const v = card.variants || {};
  const avail = Object.keys(VARIANTS).filter((k) => v[k]);
  return {
    uid: uid(), cardId: card.id, lang, name: card.name, setId: card.set?.id, setName: card.set?.name, localId: card.localId,
    official: card.set?.cardCount?.official, image: card.image || '', rarity: card.rarity || '', variants: avail.length ? avail : ['normal'],
    variant: avail[0] || 'normal', cond: 'NM', qty: 1, paid: null, manual: null, addedAt: Date.now(), cm: pickPricing(card), priceAt: Date.now(), enName: null,
  };
}

// ---------- Precios ----------
function basePrice(it) {
  const c = it.cm;
  if (!c) return null;
  const holoField = it.variant === 'reverse' || (it.variant === 'holo' && it.variants.includes('normal'));
  if (holoField) { const h = c.trendH ?? c.avg30H ?? c.avg7H ?? c.lowH; if (h) return h; }
  return c.trend ?? c.avg30 ?? c.avg ?? c.low ?? null;
}
// Variación de mercado en 30 días: tendencia actual frente a la media de 30 días de Cardmarket.
function change30(it) {
  const c = it.cm; if (!c) return null;
  const holoField = it.variant === 'reverse' || (it.variant === 'holo' && it.variants.includes('normal'));
  const now = holoField && c.trendH ? c.trendH : c.trend, old = holoField && c.avg30H ? c.avg30H : c.avg30;
  return now && old ? (now - old) / old : null;
}
const condF = (it) => S.settings.cond[it.cond] ?? 1;

function computeFactors() {
  const out = {};
  for (const l of Object.keys(LANGS)) {
    const ratios = S.items.filter((it) => it.lang === l && it.manual?.price > 0 && basePrice(it) > 0).map((it) => it.manual.price / (basePrice(it) * condF(it))).sort((a, b) => a - b);
    const conf = S.settings.factors[l] || { auto: true, v: 1 };
    const med = ratios.length ? ratios[Math.floor(ratios.length / 2)] : null;
    out[l] = { v: conf.auto && med ? +med.toFixed(2) : conf.v ?? 1, n: ratios.length, auto: conf.auto !== false };
  }
  return out;
}
let F = {};

function unitValue(it) {
  if (it.manual?.price > 0) return { v: it.manual.price, kind: 'comprobado' };
  const b = basePrice(it);
  if (b == null) return { v: null, kind: 'sin precio' };
  const f = F[it.lang]?.v ?? 1;
  return { v: b * f * condF(it), kind: f !== 1 ? 'estimado' : 'media Cardmarket' };
}
const totalValue = () => S.items.reduce((s, it) => s + (unitValue(it).v || 0) * (it.qty || 1), 0);

function recordHistory() {
  const v = +totalValue().toFixed(2), d = today();
  const last = S.history[S.history.length - 1];
  if (last && last.d === d) last.v = v; else S.history.push({ d, v });
  if (S.history.length > 1000) S.history.splice(0, S.history.length - 1000);
}

async function refreshPrices(force = false) {
  const todo = S.items.filter((it) => force || Date.now() - (it.priceAt || 0) > 20 * 3600e3);
  if (!todo.length) { S.lastRefresh = Date.now(); recordHistory(); await save(); render(); return; }
  const btn = $('refreshBtn'); btn.disabled = true;
  let done = 0, fail = 0;
  const seen = new Map();
  const queue = [...todo];
  const work = async () => {
    while (queue.length) {
      const it = queue.shift();
      if (it.manualCard) { done++; continue; }
      const key = it.lang + ':' + it.cardId;
      try {
        if (!seen.has(key)) { memo.delete(`/${it.lang}/cards/${encodeURIComponent(it.cardId)}`); seen.set(key, getCard(it.lang, it.cardId)); }
        const card = await seen.get(key);
        it.cm = pickPricing(card) || it.cm; it.priceAt = Date.now();
      } catch { fail++; }
      done++; btn.textContent = `${done}/${todo.length}`;
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));
  btn.disabled = false; btn.textContent = 'Actualizar';
  S.lastRefresh = Date.now(); recordHistory(); await save(); render();
  toast(fail ? `Precios actualizados (${fail} sin respuesta)` : 'Precios actualizados');
}

// ---------- Render ----------
function langOptions(sel, withAll) {
  return (withAll ? '<option value="">Todos los idiomas</option>' : '') + Object.entries(LANGS).map(([k, l]) => `<option value="${k}"${k === sel ? ' selected' : ''}>${l.name}</option>`).join('');
}

let langFilter = '', addLang = null, range = 30;
const sign = (n) => (n >= 0 ? '+' : '−');
function langChips(el, sel, withAll, counts) {
  const ks = Object.keys(LANGS).filter((k) => !counts || counts[k]);
  el.innerHTML = (withAll ? `<button data-l="" class="${!sel ? 'on' : ''}">Todos</button>` : '') + ks.map((k) => `<button data-l="${k}" class="${sel === k ? 'on' : ''}">${LANGS[k].name}${counts ? ` · ${counts[k]}` : ''}</button>`).join('');
}
let viewMode = 'list';
const pct = (x) => `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(1).replace('.', ',')} %`;
function chgHtml(it) { const c = change30(it); return c == null ? '' : `<span class="chg ${c > 0.0005 ? 'up' : c < -0.0005 ? 'down' : ''}">${pct(c)}</span>`; }
function cardLi(it, i) {
  const u = unitValue(it), q = it.qty || 1;
  const img = it.image ? `<img loading="lazy" src="${esc(imgUrl(it.image))}" alt="">` : `<span class="noimg">${esc(it.name)}</span>`;
  let sub = '';
  if (it.paid != null && u.v != null) { const d = (u.v - it.paid) * q; sub = `<span class="sub">costó ${eur(it.paid * q)} <span class="${d >= 0 ? 'up' : 'down'}">${sign(d)}${eur(Math.abs(d))}</span></span>`; }
  else if (u.kind === 'estimado' || u.kind === 'comprobado') sub = `<span class="sub">${u.kind}</span>`;
  const meta = `${esc(it.setName || '')} · ${esc(it.localId || '')}${it.official ? '/' + esc(it.official) : ''}`;
  const tags = `<b>${esc(it.lang.toUpperCase())}</b>${it.variant !== 'normal' ? ' · ' + esc(VARIANTS[it.variant] || it.variant) : ''} · ${esc(it.cond)}${q > 1 ? ` · ×${q}` : ''}`;
  return `<li data-i="${i}"><div class="ph">${img}<span class="lang">${esc(it.lang.toUpperCase())}</span>${q > 1 ? `<span class="qty">×${q}</span>` : ''}</div>
  <div><div class="nm">${esc(it.name)}</div><div class="meta">${meta}</div><div class="meta">${tags}</div></div>
  <div class="right"><span class="val">${u.v == null ? 'Sin precio' : eur(u.v * q)}</span>${chgHtml(it)}${sub}</div></li>`;
}
function renderMovers() {
  const ms = S.items.map((it, i) => ({ it, i, c: change30(it), v: unitValue(it).v })).filter((m) => m.c != null && m.v >= 0.5 && Math.abs(m.c) >= 0.02)
    .sort((a, b) => Math.abs(b.c) - Math.abs(a.c)).slice(0, 12);
  $('moversBox').hidden = ms.length < 2;
  $('movers').innerHTML = ms.map((m) => `<li data-i="${m.i}">${m.it.image ? `<img loading="lazy" src="${esc(imgUrl(m.it.image))}" alt="">` : '<img alt="">'}<div class="nm">${esc(m.it.name)}</div><div class="pr"><span>${eur(m.v)}</span><span class="${m.c >= 0 ? 'up' : 'down'}">${pct(m.c)}</span></div></li>`).join('');
}
$('movers').addEventListener('click', (e) => { const li = e.target.closest('li[data-i]'); if (li) openSheet(S.items[+li.dataset.i], false); });
document.querySelector('.viewtoggle').onclick = (e) => { const b = e.target.closest('button[data-vw]'); if (!b) return; viewMode = b.dataset.vw; try { localStorage.setItem('pkmn:view', viewMode); } catch {} applyView(); };
function applyView() { $('cardList').className = viewMode; document.querySelectorAll('.viewtoggle button').forEach((x) => x.classList.toggle('on', x.dataset.vw === viewMode)); }
try { viewMode = localStorage.getItem('pkmn:view') || 'list'; } catch {}
applyView();

function render() {
  F = computeFactors();
  const tot = totalValue();
  $('totalValue').textContent = eur(tot);
  // cambio en el rango elegido
  const pts = rangePts(), dl = $('totalDelta');
  if (pts.length > 1) { const d = tot - pts[0].v, pc = pts[0].v ? (d / pts[0].v) * 100 : 0; dl.textContent = `${sign(d)}${eur(Math.abs(d))} (${pct(pc / 100)})`; dl.className = d >= 0 ? 'up' : 'down'; $('rangeLbl').textContent = range === 7 ? 'esta semana' : range === 30 ? 'este mes' : range === 90 ? 'en 3 meses' : range === 365 ? 'este año' : 'desde el inicio'; }
  else { dl.textContent = ''; $('rangeLbl').textContent = S.items.length ? 'La gráfica crece día a día' : ''; }
  const paid = S.items.reduce((s, it) => s + (it.paid || 0) * (it.qty || 1), 0);
  const withPaid = S.items.filter((it) => it.paid != null);
  const valPaid = withPaid.reduce((s, it) => s + (unitValue(it).v || 0) * (it.qty || 1), 0), g = valPaid - paid;
  $('stCards').textContent = S.items.reduce((s, it) => s + (it.qty || 1), 0);
  $('stCost').textContent = withPaid.length ? eur(paid) : '—';
  const sg = $('stGain'); sg.textContent = withPaid.length ? `${sign(g)}${eur(Math.abs(g))}` : '—'; sg.className = withPaid.length ? (g >= 0 ? 'up' : 'down') : '';
  $('costNote').textContent = withPaid.length && withPaid.length < S.items.length ? `Coste y ganancia de ${withPaid.length} de ${S.items.length} cartas: añade el precio de compra en las demás.` : (!withPaid.length && S.items.length ? 'Pon el precio de compra en tus cartas para ver cuánto has ganado.' : '');
  $('updatedInfo').textContent = S.lastRefresh ? `Precios de Cardmarket · actualizados ${new Date(S.lastRefresh).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' })}` : '';
  // filtros
  const counts = {}; S.items.forEach((it) => (counts[it.lang] = (counts[it.lang] || 0) + (it.qty || 1)));
  if (langFilter && !counts[langFilter]) langFilter = '';
  langChips($('langChips'), langFilter, true, counts); $('langChips').hidden = Object.keys(counts).length < 2;
  const q = $('q').value.trim().toLowerCase(), so = $('sort').value;
  let list = S.items.map((it, i) => [it, i]).filter(([it]) => (!langFilter || it.lang === langFilter) && (!q || `${it.name} ${it.setName} ${it.localId} ${it.enName || ''}`.toLowerCase().includes(q)));
  const val = (it) => (unitValue(it).v || 0) * (it.qty || 1);
  const gain = (it) => it.paid == null ? null : ((unitValue(it).v || 0) - it.paid) * (it.qty || 1);
  if (so === 'gain' || so === 'loss') list = list.filter(([it]) => gain(it) != null);
  list.sort(([a], [b]) => so === 'change' ? (change30(b) ?? -9) - (change30(a) ?? -9) : so === 'gain' ? gain(b) - gain(a) : so === 'loss' ? gain(a) - gain(b) : so === 'value' ? val(b) - val(a) : so === 'recent' ? b.addedAt - a.addedAt : so === 'name' ? a.name.localeCompare(b.name) : (a.setId || '').localeCompare(b.setId || '') || (parseInt(a.localId) || 0) - (parseInt(b.localId) || 0));
  $('cardList').innerHTML = list.slice(0, 400).map(([it, i]) => cardLi(it, i)).join('');
  $('emptyState').hidden = S.items.length > 0;
  document.querySelector('#view-collection .toolbar').hidden = !S.items.length; $('listHead').hidden = !S.items.length;
  $('listCount').textContent = list.length !== S.items.length ? `${list.length} de ${S.items.length}` : S.items.length || '';
  renderMovers();
  drawChart();
  if (!$('view-sets').hidden) renderSets();
  if (!$('view-settings').hidden) renderSettings();
}
function rangePts() {
  const h = [...S.history];
  const t = today(); if (S.items.length && (!h.length || h[h.length - 1].d !== t)) h.push({ d: t, v: totalValue() });
  if (!range) return h;
  const from = new Date(Date.now() - range * DAY); const f = `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, '0')}-${String(from.getDate()).padStart(2, '0')}`;
  return h.filter((p) => p.d >= f);
}
function drawChart() {
  const svg = $('chart'), w = svg.clientWidth || 340, hgt = 150, pts = rangePts();
  svg.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
  if (pts.length < 2) { svg.innerHTML = `<line x1="0" x2="${w}" y1="${hgt / 2}" y2="${hgt / 2}" stroke="#2a2a2d" stroke-dasharray="4 6"/><text x="${w / 2}" y="${hgt / 2 - 10}" text-anchor="middle" fill="#8e8e93" font-size="13">${S.items.length ? 'Mañana verás aquí cómo cambia el valor' : 'Aquí verás cómo cambia el valor'}</text>`; return; }
  const up = pts[pts.length - 1].v >= pts[0].v, col = up ? '#30d158' : '#ff453a';
  const vs = pts.map((p) => p.v), min = Math.min(...vs), max = Math.max(...vs), span = max - min || 1;
  const x = (i) => 2 + (i * (w - 4)) / (pts.length - 1), y = (v) => 10 + (1 - (v - min) / span) * (hgt - 30);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  svg.innerHTML = `<defs><linearGradient id="gf" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".22"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
  <path d="${d} L${x(pts.length - 1)},${hgt - 18} L${x(0)},${hgt - 18}Z" fill="url(#gf)"/><path d="${d}" fill="none" stroke="${col}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
  <circle cx="${x(pts.length - 1)}" cy="${y(pts[pts.length - 1].v)}" r="4" fill="${col}"/>
  <text x="2" y="${hgt - 2}" font-size="11" fill="#8e8e93">${esc(pts[0].d.slice(8))}/${esc(pts[0].d.slice(5, 7))}</text><text x="${w - 2}" y="${hgt - 2}" font-size="11" text-anchor="end" fill="#8e8e93">hoy</text>`;
}
$('ranges').onclick = (e) => { const b = e.target.closest('button[data-r]'); if (!b) return; range = +b.dataset.r; document.querySelectorAll('#ranges button').forEach((x) => x.classList.toggle('on', x === b)); render(); };
$('langChips').onclick = (e) => { const b = e.target.closest('button[data-l]'); if (b) { langFilter = b.dataset.l; render(); } };
$('addLangChips').onclick = (e) => { const b = e.target.closest('button[data-l]'); if (b) { addLang = b.dataset.l; langChips($('addLangChips'), addLang); } };
document.addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (b) show(b.dataset.go); });

// ---------- Ficha ----------
let editing = null; // {item, isNew}
function cmLink(it) {
  const name = it.lang === 'ja' || it.lang === 'ko' ? (it.enName || it.name) : (it.enName || it.name);
  const l = LANGS[it.lang]?.cm || 1;
  const p = it.cm?.idProduct;
  return p ? `https://www.cardmarket.com/es/Pokemon/Products?idProduct=${p}&language=${l}` : `https://www.cardmarket.com/es/Pokemon/Products/Search?searchString=${encodeURIComponent(name)}&language=${l}`;
}
function fillSheetPrice() {
  const it = editing.item;
  it.lang = $('sLang').value; it.variant = $('sVariant').value; it.cond = $('sCond').value;
  const m = parseFloat($('sManual').value);
  const tmp = { ...it, manual: m > 0 ? { price: m } : null };
  const u = unitValue(tmp), b = basePrice(it);
  $('sPrice').textContent = eur(u.v);
  const f = F[it.lang]?.v ?? 1;
  $('sPriceNote').textContent = u.kind === 'comprobado' ? 'Precio comprobado por ti' : b == null ? 'Sin precio en Cardmarket: añade el precio comprobado' :
    `Media Cardmarket ${eur(b)}${f !== 1 ? ` × idioma ${f}` : ''}${condF(it) !== 1 ? ` × estado ${condF(it)}` : ''}`;
  $('sCm').href = cmLink(it);
  const paid = parseFloat($('sPaid').value), q = Math.max(1, parseInt($('sQty').value) || 1), gEl = $('sGain');
  if (paid >= 0 && u.v != null) { const g = (u.v - paid) * q; gEl.className = 'small g ' + (g >= 0 ? 'up' : 'down'); gEl.innerHTML = `<span class="muted" style="display:block;font-weight:500">Desde la compra (${eur(paid * q)})</span><span style="font-size:20px">${sign(g)}${eur(Math.abs(g))}</span>${paid > 0 ? `<span style="display:block">${pct(g / (paid * q))}</span>` : ''}`; }
  else { gEl.className = 'small muted'; gEl.textContent = 'Pon el precio de compra para ver si has ganado o perdido.'; }
}
function openSheet(item, isNew) {
  editing = { item: { ...item }, isNew };
  const it = editing.item;
  $('sImg').src = imgUrl(it.image, 'high'); $('sName').textContent = it.name;
  $('sSet').textContent = `${it.setName || ''} · ${it.localId || ''}${it.official ? '/' + it.official : ''}${it.rarity ? ' · ' + it.rarity : ''}`;
  $('sLang').innerHTML = langOptions(it.lang);
  $('sVariant').innerHTML = it.variants.map((v) => `<option value="${v}"${v === it.variant ? ' selected' : ''}>${VARIANTS[v] || v}</option>`).join('');
  $('sCond').innerHTML = Object.entries(CONDS).map(([k, n]) => `<option value="${k}"${k === it.cond ? ' selected' : ''}>${n}</option>`).join('');
  $('sQty').value = it.qty || 1; $('sPaid').value = it.paid ?? ''; $('sManual').value = it.manual?.price ?? '';
  $('sDelete').hidden = isNew; $('sSave').textContent = isNew ? 'Añadir' : 'Guardar';
  fillSheetPrice();
  $('sheet').showModal();
  if (!it.enName && it.lang !== 'en' && it.lang !== 'ja' && it.lang !== 'ko' && it.cardId && !it.manualCard) {
    getCard('en', it.cardId).then((c) => { it.enName = c.name; fillSheetPrice(); }).catch(() => {});
  }
}
['sLang', 'sVariant', 'sCond', 'sManual', 'sPaid', 'sQty'].forEach((id) => $(id).addEventListener('input', fillSheetPrice));
$('sCancel').onclick = () => $('sheet').close();
$('sClose').onclick = () => $('sheet').close();
$('sheet').addEventListener('click', (e) => { if (e.target === $('sheet')) $('sheet').close(); });
$('sSave').onclick = async () => {
  const it = editing.item;
  it.qty = Math.max(1, parseInt($('sQty').value) || 1);
  const paid = parseFloat($('sPaid').value); it.paid = paid >= 0 ? paid : null;
  const m = parseFloat($('sManual').value);
  if (m > 0) { if (it.manual?.price !== m) it.manual = { price: m, date: today() }; } else it.manual = null;
  const langChanged = editing.isNew ? false : S.items.find((x) => x.uid === it.uid)?.lang !== it.lang;
  if (editing.isNew) S.items.push(it); else S.items[S.items.findIndex((x) => x.uid === it.uid)] = it;
  $('sheet').close();
  if (langChanged && !it.manualCard) { try { const c = await getCard(it.lang, it.cardId); Object.assign(it, { name: c.name, setName: c.set?.name, image: c.image || it.image, cm: pickPricing(c) || it.cm }); } catch {} }
  recordHistory(); await save(); render();
  toast(editing.isNew ? `${it.name} añadida` : 'Guardado');
};
$('sDelete').onclick = async () => {
  if ($('sDelete').dataset.armed !== '1') { $('sDelete').dataset.armed = '1'; $('sDelete').textContent = '¿Seguro? Pulsa otra vez'; setTimeout(() => { $('sDelete').dataset.armed = ''; $('sDelete').textContent = 'Eliminar'; }, 3000); return; }
  $('sDelete').dataset.armed = ''; $('sDelete').textContent = 'Eliminar';
  S.items = S.items.filter((x) => x.uid !== editing.item.uid);
  $('sheet').close(); recordHistory(); await save(); render(); toast('Carta eliminada');
};
$('cardList').addEventListener('click', (e) => { const li = e.target.closest('li[data-i]'); if (li) openSheet(S.items[+li.dataset.i], false); });

// ---------- Añadir a mano ----------
let addCands = [];
async function addSearch() {
  const name = $('addQ').value.trim(), num = $('addNum').value.trim().split('/')[0], lang = addLang;
  if (!name && !num) return;
  $('addStatus').textContent = 'Buscando…'; $('addResults').innerHTML = '';
  try {
    const qs = new URLSearchParams(); if (name) qs.set('name', name); if (num) qs.set('localId', num);
    let res = await api(`/${lang}/cards?${qs}`);
    if (!res.length && num && /^\d+$/.test(num)) { qs.set('localId', num.padStart(3, '0')); res = await api(`/${lang}/cards?${qs}`); }
    addCands = res.slice(0, 60);
    $('addStatus').textContent = res.length ? `${res.length} resultados${res.length > 60 ? ' (mostrando 60, afina con el número)' : ''}` : 'Sin resultados en TCGdex. Puedes añadirla como carta manual.';
    $('addResults').innerHTML = addCands.map((c, i) => `<li data-a="${i}"><div class="ph">${c.image ? `<img loading="lazy" src="${esc(imgUrl(c.image))}" alt="">` : `<span class="noimg">${esc(c.name)}<br>sin imagen</span>`}</div><div class="nm">${esc(c.name)}</div><div class="meta">${esc(c.id)}</div></li>`).join('')
      + `<li data-manual="1"><div class="ph"><span class="noimg">+ Añadir como carta manual<br><br>Para cartas que no están en la base de datos, como muchas coreanas</span></div></li>`;
  } catch { $('addStatus').textContent = 'No se pudo conectar con TCGdex. Revisa la conexión.'; }
}
$('addSearch').onclick = addSearch;
$('addQ').addEventListener('keydown', (e) => e.key === 'Enter' && addSearch());
$('addResults').addEventListener('click', async (e) => {
  const li = e.target.closest('li'); if (!li) return;
  const lang = addLang;
  if (li.dataset.manual) {
    const num = $('addNum').value.trim().split('/');
    openSheet({ uid: uid(), manualCard: true, cardId: null, lang, name: $('addQ').value.trim() || 'Carta', setName: 'Manual', localId: num[0] || '', official: num[1] || '', image: '', rarity: '', variants: Object.keys(VARIANTS), variant: 'normal', cond: 'NM', qty: 1, paid: null, manual: null, addedAt: Date.now(), cm: null, priceAt: Date.now() }, true);
    return;
  }
  const c = addCands[+li.dataset.a];
  try { li.style.opacity = .5; const full = await getCard(lang, c.id); openSheet(itemFromCard(full, lang), true); } catch { toast('No se pudo cargar la carta'); } finally { li.style.opacity = 1; }
});

// ---------- Sets ----------
async function renderSets() {
  const groups = new Map();
  for (const it of S.items) { if (!it.setId || it.manualCard) continue; const k = it.lang + '|' + it.setId; if (!groups.has(k)) groups.set(k, { lang: it.lang, setId: it.setId, setName: it.setName, official: it.official, ids: new Set() }); groups.get(k).ids.add(it.localId); }
  const arr = [...groups.values()].sort((a, b) => b.ids.size / (b.official || 999) - a.ids.size / (a.official || 999));
  $('setList').innerHTML = arr.length ? arr.map((g, i) => { const tot = g.official || 0, own = [...g.ids].filter((x) => !tot || (parseInt(x) || 999) <= tot).length, pct = tot ? Math.min(100, (own / tot) * 100) : 0;
    return `<li><div class="head"><span>${esc(g.setName)} <span class="tag">${esc(g.lang.toUpperCase())}</span></span><span>${own}/${tot || '?'}</span></div><div class="bar"><i style="width:${pct.toFixed(1)}%"></i></div>
    <button class="ghost" data-g="${i}">Ver las que faltan</button><div class="missing" id="miss-${i}"></div></li>`; }).join('') : '<li class="muted">Cuando añadas cartas verás aquí cuánto llevas de cada set.</li>';
  $('setList').onclick = async (e) => {
    const b = e.target.closest('button[data-g]'); if (!b) return; const g = arr[+b.dataset.g], box = $('miss-' + b.dataset.g);
    box.textContent = 'Cargando…';
    try { const set = await getSet(g.lang, g.setId); const miss = set.cards.filter((c) => !g.ids.has(c.localId) && (!g.official || (parseInt(c.localId) || 0) <= g.official));
      box.innerHTML = miss.length ? miss.map((c) => `<span class="tag">${esc(c.localId)} ${esc(c.name)}</span>`).join('') : '¡Set completo!'; }
    catch { box.textContent = 'No se pudo cargar el set.'; }
  };
}

// ---------- Añadir set completo ----------
const bulk = { set: null, lastBatch: null };
const normNum = (x) => { const t = String(x).trim().toUpperCase(); return /^\d+$/.test(t) ? String(parseInt(t, 10)) : t; };
function parseMissing(txt) {
  const out = new Set();
  for (const part of String(txt).split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)-(\d+)$/);
    if (m) { let a = +m[1], b = +m[2]; if (a > b) [a, b] = [b, a]; for (let i = a; i <= b && i - a < 500; i++) out.add(String(i)); }
    else out.add(normNum(part));
  }
  return out;
}
function bulkPlan() {
  const set = bulk.set; if (!set) return null;
  const lang = $('bLang').value, off = set.cardCount?.official || 0, miss = parseMissing($('bMiss').value);
  const owned = new Set(S.items.filter((it) => it.lang === lang && it.setId === set.id).map((it) => normNum(it.localId)));
  const inRange = (c) => $('bSecret').checked || !off || !/^\d+$/.test(c.localId) || parseInt(c.localId, 10) <= off;
  const cards = (set.cards || []).filter(inRange);
  const add = cards.filter((c) => !miss.has(normNum(c.localId)) && !owned.has(normNum(c.localId)));
  const all = new Set((set.cards || []).map((c) => normNum(c.localId)));
  const invalid = [...miss].filter((x) => !all.has(x));
  const secret = (set.cards || []).length - (set.cards || []).filter((c) => !off || !/^\d+$/.test(c.localId) || parseInt(c.localId, 10) <= off).length;
  return { lang, add, invalid, off, secret, all: all.size, total: cards.length, missing: cards.filter((c) => miss.has(normNum(c.localId))).length, owned: cards.filter((c) => owned.has(normNum(c.localId))).length };
}
function bulkInfo() {
  const p = bulkPlan(), b = $('bAdd');
  b.dataset.armed = ''; b.textContent = 'Añadir';
  if (!p) { b.disabled = true; return; }
  if (!p.total) { $('bInfo').textContent = 'Este set no tiene cartas en la base de datos para este idioma. Añádelas a mano desde Buscar.'; b.disabled = true; return; }
  const head = `Este set tiene ${p.all} cartas${p.secret ? ` (${p.off} normales + ${p.secret} secretas)` : ''}.`;
  if (p.invalid.length) { $('bInfo').innerHTML = `${head}<br><b class="down">Estos números no existen en el set: ${esc(p.invalid.slice(0, 15).join(', '))}${p.invalid.length > 15 ? '…' : ''}</b>`; b.disabled = true; b.textContent = 'Corrige los números'; return; }
  $('bInfo').textContent = `${head} Te faltan ${p.missing} · ya tenías ${p.owned} · se añadirán ${p.add.length}${p.secret && !$('bSecret').checked ? ' (sin las secretas)' : ''}`;
  b.disabled = !p.add.length; if (p.add.length) b.textContent = `Añadir ${p.add.length} cartas`;
}
async function bulkLoadSets() {
  const lang = $('bLang').value; $('bSet').innerHTML = '<option value="">Cargando…</option>'; bulk.set = null; bulkInfo();
  try { const sets = (await getSets(lang)).slice().reverse();
    $('bSet').innerHTML = '<option value="">Elige un set</option>' + sets.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}${x.cardCount?.official ? ` (${x.cardCount.official})` : ''}</option>`).join(''); }
  catch { $('bSet').innerHTML = '<option value="">No se pudieron cargar los sets</option>'; }
}
function initBulk() {
  if (initBulk.done) return; initBulk.done = true;
  $('bLang').innerHTML = Object.entries(LANGS).map(([k, l]) => `<option value="${k}">${l.name}</option>`).join('');
  $('bLang').value = S.settings.scanLang || 'es';
  $('bLang').onchange = bulkLoadSets;
  $('bSet').onchange = async () => { bulk.set = null; bulkInfo(); const id = $('bSet').value; if (!id) return; $('bInfo').textContent = 'Cargando set…';
    try { bulk.set = await getSet($('bLang').value, id); } catch { $('bInfo').textContent = 'No se pudo cargar el set.'; return; } bulkInfo(); };
  $('bMiss').oninput = bulkInfo; $('bSecret').onchange = bulkInfo;
  $('bAdd').onclick = async () => {
    const b = $('bAdd'), p = bulkPlan(); if (!p || !p.add.length) return;
    if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = `¿Añadir ${p.add.length} cartas? Pulsa otra vez`; return; }
    b.dataset.armed = ''; b.disabled = true;
    const batch = uid(), queue = p.add.slice(), done = []; let n = 0;
    const work = async () => { while (queue.length) { const c = queue.shift();
      try { const full = await getCard(p.lang, c.id); const it = itemFromCard(full, p.lang); it.batch = batch; done.push(it); } catch {}
      b.textContent = `Añadiendo… ${++n}/${p.add.length}`; } };
    await Promise.all(Array.from({ length: 6 }, work));
    S.items.push(...done); bulk.lastBatch = { id: batch, n: done.length };
    recordHistory(); await save(); render();
    $('bMiss').value = ''; $('bUndo').hidden = !done.length; bulkInfo();
    toast(done.length === p.add.length ? `${done.length} cartas añadidas` : `${done.length} de ${p.add.length} añadidas (algunas fallaron, vuelve a pulsar)`);
  };
  $('bUndo').onclick = async () => { const lb = bulk.lastBatch; if (!lb) return;
    S.items = S.items.filter((it) => it.batch !== lb.id); bulk.lastBatch = null; $('bUndo').hidden = true;
    recordHistory(); await save(); render(); bulkInfo(); toast(`${lb.n} cartas quitadas`); };
  bulkLoadSets();
}

// ---------- Ajustes ----------
function renderSettings() {
  $('factorRows').innerHTML = Object.entries(LANGS).map(([k, l]) => { const f = F[k]; return `<tr><td>${l.name}</td><td>${f.auto && f.n ? `<b>${f.v}</b> <span class="muted small">auto</span>` : `<input data-f="${k}" type="number" step="0.05" min="0" value="${S.settings.factors[k]?.v ?? 1}" inputmode="decimal">`}</td><td>${f.n}${f.n ? ` <button class="ghost" data-auto="${k}">${f.auto ? 'Fijar a mano' : 'Usar auto'}</button>` : ''}</td></tr>`; }).join('');
  $('condRows').innerHTML = Object.entries(CONDS).map(([k, n]) => `<tr><td>${n}</td><td><input data-c="${k}" type="number" step="0.05" min="0" value="${S.settings.cond[k] ?? 1}" inputmode="decimal"></td></tr>`).join('');
  $('backupInfo').textContent = S.lastBackup ? `Última copia: ${new Date(S.lastBackup).toLocaleDateString('es-ES')}` : 'Aún no has hecho ninguna copia. Guárdala en iCloud Drive desde el menú Compartir.';
}
$('view-settings').addEventListener('change', async (e) => {
  const t = e.target;
  if (t.dataset.f) { const k = t.dataset.f; S.settings.factors[k] = { ...(S.settings.factors[k] || {}), v: parseFloat(t.value) || 1, auto: S.settings.factors[k]?.auto ?? true }; }
  else if (t.dataset.c) S.settings.cond[t.dataset.c] = parseFloat(t.value) || 0;
  else return;
  recordHistory(); await save(); render();
});
$('view-settings').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-auto]'); if (!b) return; const k = b.dataset.auto, cur = S.settings.factors[k] || { v: 1, auto: true };
  S.settings.factors[k] = { auto: !(cur.auto !== false), v: F[k].v }; recordHistory(); await save(); render();
});

function download(name, text, type) {
  const blob = new Blob([text], { type }), a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
$('exportCsv').onclick = () => {
  const cols = ['nombre', 'set', 'numero', 'idioma', 'variante', 'estado', 'cantidad', 'valor_unidad_eur', 'tipo_precio', 'media_cardmarket_eur', 'precio_compra_eur_u', 'ganancia_eur', 'id_tcgdex'];
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = S.items.map((it) => { const u = unitValue(it); return [it.name, it.setName, `${it.localId}${it.official ? '/' + it.official : ''}`, it.lang, VARIANTS[it.variant] || it.variant, it.cond, it.qty, u.v?.toFixed(2), u.kind, basePrice(it)?.toFixed(2), it.paid, it.paid != null && u.v != null ? ((u.v - it.paid) * (it.qty || 1)).toFixed(2) : '', it.cardId].map(q).join(';'); });
  download(`coleccion-pokemon-${today()}.csv`, '\ufeff' + [cols.join(';'), ...rows].join('\n'), 'text/csv');
};
$('backup').onclick = async () => { S.lastBackup = Date.now(); await save(); download(`copia-coleccion-${today()}.json`, JSON.stringify(S), 'application/json'); renderSettings(); };
$('restore').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try { const d = JSON.parse(await f.text()); if (!Array.isArray(d.items)) throw 0; S = { ...S, ...d, settings: { ...S.settings, ...d.settings } }; await save(); render(); toast(`Copia restaurada: ${S.items.length} cartas`); }
  catch { toast('Ese archivo no es una copia válida'); }
  e.target.value = '';
};

// ---------- Escáner ----------
let stream = null, ocr = null, ocrLoading = null, scanning = false, burstTimer = null, lastAdded = { id: '', t: 0 };
function camUI(on, msg) { $('camOff').hidden = on; if (msg) $('camMsg').textContent = msg; }
async function startCam(fromTap) {
  if (stream) { camUI(true); return; }
  if (!navigator.mediaDevices?.getUserMedia) { camUI(false, 'Este navegador no deja usar la cámara. Ábrela en Safari en el iPhone, o elige una foto.'); return; }
  $('camOn').disabled = true; $('camOn').textContent = 'Abriendo cámara…';
  const tries = [{ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false }, { video: { facingMode: 'environment' }, audio: false }, { video: true, audio: false }];
  let err = null;
  for (const c of tries) { try { stream = await navigator.mediaDevices.getUserMedia(c); break; } catch (e) { err = e; if (e.name === 'NotAllowedError' || e.name === 'SecurityError') break; } }
  $('camOn').disabled = false; $('camOn').textContent = 'Activar cámara';
  if (!stream) {
    const n = err?.name;
    camUI(false, n === 'NotAllowedError' || n === 'SecurityError'
      ? 'No hay permiso para la cámara. En el iPhone ve a Ajustes > Apps > Safari > Cámara y elige «Preguntar» o «Permitir». Si usas la app desde la pantalla de inicio y no te lo pregunta, ábrela una vez en Safari, acepta el permiso y vuelve.'
      : n === 'NotFoundError' || n === 'OverconstrainedError' ? 'No se encuentra ninguna cámara en este dispositivo. Ábrela en el iPhone o elige una foto.'
      : n === 'NotReadableError' ? 'La cámara la está usando otra app. Ciérrala y vuelve a intentarlo.'
      : 'No se pudo abrir la cámara. Vuelve a intentarlo o elige una foto.');
    return;
  }
  try { localStorage.setItem('pkmn:camOk', '1'); } catch {}
  const v = $('video'); v.srcObject = stream;
  try { await v.play(); } catch {}
  try { const [t] = stream.getVideoTracks(); const cap = t.getCapabilities?.(); if (cap?.focusMode?.includes('continuous')) await t.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch {}
  camUI(true);
  $('scanStatus').textContent = ocr ? 'Encaja la carta en el marco y pulsa el botón amarillo' : 'Preparando el lector…';
}
function stopCam() { stream?.getTracks().forEach((t) => t.stop()); stream = null; clearInterval(burstTimer); burstTimer = null; $('burst').checked = false; }
async function getOcr() {
  if (ocr) return ocr;
  if (!ocrLoading) ocrLoading = (async () => {
    for (let i = 0; i < 50 && !window.Tesseract; i++) await new Promise((r) => setTimeout(r, 100));
    if (stream) $('scanStatus').textContent = 'Preparando el lector (solo la primera vez)…';
    const w = await Tesseract.createWorker('eng');
    await w.setParameters({ tessedit_pageseg_mode: '6' });
    ocr = w; return w;
  })();
  return ocrLoading;
}

// Recorta el área del marco de la imagen de vídeo (o foto) a un canvas de carta.
function cropCard(src, sw, sh, fromVideo) {
  const c = $('snap'), W = 630, H = 880; c.width = W; c.height = H; const ctx = c.getContext('2d', { willReadFrequently: true });
  let sx, sy, sW, sH;
  if (fromVideo) {
    const box = $('video').getBoundingClientRect(), g = document.querySelector('.guide').getBoundingClientRect();
    const scale = Math.max(box.width / sw, box.height / sh), offX = (box.width - sw * scale) / 2, offY = (box.height - sh * scale) / 2;
    sx = (g.left - box.left - offX) / scale; sy = (g.top - box.top - offY) / scale; sW = g.width / scale; sH = g.height / scale;
    // margen alrededor del marco por si la carta no está perfectamente encajada
    const m = 0.06, nx = Math.max(0, sx - sW * m), ny = Math.max(0, sy - sH * m);
    sW = Math.min(sw - nx, sW * (1 + 2 * m)); sH = Math.min(sh - ny, sH * (1 + 2 * m)); sx = nx; sy = ny;
  } else { // foto: supone la carta centrada ocupando casi toda la imagen
    const r = 63 / 88; if (Math.abs(sw / sh - r) < 0.03) { sx = 0; sy = 0; sW = sw; sH = sh; } else if (sw / sh > r) { sH = sh * 0.96; sW = sH * r; } else { sW = sw * 0.96; sH = sW / r; } sx = (sw - sW) / 2; sy = (sh - sH) / 2;
  }
  ctx.drawImage(src, sx, sy, sW, sH, 0, 0, W, H);
  return c;
}
function strip(card, y0, y1, x0 = 0, x1 = 1, k = 2.4, bin = false) {
  const s = document.createElement('canvas'), w = (x1 - x0) * card.width, h = (y1 - y0) * card.height;
  s.width = w * k; s.height = h * k; const ctx = s.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high'; ctx.drawImage(card, x0 * card.width, y0 * card.height, w, h, 0, 0, s.width, s.height);
  const d = ctx.getImageData(0, 0, s.width, s.height), p = d.data;
  for (let i = 0; i < p.length; i += 4) { let g = 0.3 * p[i] + 0.59 * p[i + 1] + 0.11 * p[i + 2]; g = Math.max(0, Math.min(255, (g - 128) * 1.6 + 128)); if (bin) g = g > 150 ? 255 : 0; p[i] = p[i + 1] = p[i + 2] = g; }
  ctx.putImageData(d, 0, 0); return s;
}
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
function similarity(a, b) {
  a = norm(a); b = norm(b); if (!a || !b) return 0; if (a.includes(b) || b.includes(a)) return 1;
  const grams = (s) => { const g = new Set(); for (let i = 0; i < s.length - 1; i++) g.add(s.slice(i, i + 2)); return g; };
  const A = grams(a), B = grams(b); let n = 0; A.forEach((x) => B.has(x) && n++); return (2 * n) / (A.size + B.size || 1);
}
function detectLang(text) {
  const t = text.toLowerCase();
  const m = text.match(/\b(EN|ES|FR|DE|IT|PT)\b/); if (m) return m[1].toLowerCase();
  const kw = { es: ['debilidad', 'resistencia', 'retirada', 'ilustr'], en: ['weakness', 'resistance', 'retreat', 'illus'], fr: ['faiblesse', 'retraite'], de: ['schwache', 'resistenz', 'ruckzug'], it: ['debolezza', 'ritirata'], pt: ['fraqueza', 'recuo'] };
  const tn = t.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  let best = null, bs = 0; for (const [l, ws] of Object.entries(kw)) { const s = ws.filter((w) => tn.includes(w)).length; if (s > bs) { bs = s; best = l; } }
  return best;
}

// Lee "136/189" aunque el OCR se coma la barra ("136189") o confunda dígitos parecidos; valida el total contra los sets reales.
const CONF = { 1: '7', 7: '1', 5: '8', 8: '56', 6: '8', 0: '8', 3: '8', 9: '8' };
function variants(d) {
  const out = new Set([d]);
  for (let i = 0; i < d.length; i++) for (const r of CONF[d[i]] || '') out.add(d.slice(0, i) + r + d.slice(i + 1));
  return [...out];
}
function parseNumbers(text, totals) {
  const t = String(text || '').replace(/[Oo]/g, '0').replace(/[Il|]/g, (c) => (c === '|' ? '/' : '1'));
  const out = [];
  const add = (a, b, w) => variants(b).forEach((tb, k) => { const T = parseInt(tb, 10), N = parseInt(a, 10); if (totals.has(T) && N > 0 && N <= T * 1.6) out.push({ num: N, total: T, w: w - (k ? 0.08 : 0) }); });
  for (const m of t.matchAll(/(\d{1,3})\s*\/\s*(\d{2,3})/g)) add(m[1], m[2], 0.12);
  for (const m of t.matchAll(/(?<![\d©])(\d{4,6})(?!\d)/g)) { const d = m[1]; for (let i = 1; i <= 3 && i <= d.length - 2; i++) add(d.slice(0, i), d.slice(i), 0.06); }
  return out;
}
async function identify(card) {
  const w = await getOcr();
  const bottom = (await w.recognize(strip(card, 0.82, 1))).data.text;
  const lang0 = ['ja', 'ko'].includes($('scanLang').value) ? $('scanLang').value : null;
  const mid = (await w.recognize(strip(card, 0.68, 0.86))).data.text;
  const langGuess = lang0 || detectLang(bottom + ' ' + mid) || $('scanLang').value;
  const totals = new Set((await getSets(langGuess)).map((s) => s.cardCount?.official).filter(Boolean));
  let nums = parseNumbers(bottom, totals);
  await w.setParameters({ tessedit_char_whitelist: '0123456789/', tessedit_pageseg_mode: '11' });
  for (const [y0, x1, k, bin] of [[0.86, 0.6, 4, false], [0.82, 0.6, 3, true], [0.88, 0.55, 4, true], [0.8, 1, 3, false]]) {
    nums = nums.concat(parseNumbers((await w.recognize(strip(card, y0, 1, 0, x1, k, bin))).data.text, totals));
    if (nums.some((n) => n.w >= 0.12)) break;
  }
  await w.setParameters({ tessedit_char_whitelist: '', tessedit_pageseg_mode: '6' });
  const seenN = new Map(); for (const n of nums) { const k = n.num + '/' + n.total; if (!seenN.has(k) || seenN.get(k).w < n.w) seenN.set(k, n); }
  nums = [...seenN.values()].sort((x, y) => y.w - x.w).slice(0, 6);
  const lang = langGuess;
  const top = (await w.recognize(strip(card, 0.0, 0.17, 0.02, 0.85))).data.text;
  const lines = top.split('\n').map((s) => s.replace(/[^A-Za-zÀ-ÿ0-9 '\-.]/g, '').trim()).filter((l) => l.length > 2 && !/evolu|evolv|entwick|fase|stage|basic|b[aá]sico/i.test(l));
  const nameGuess = lines.join(' | ');
  const nameScore = (n) => Math.max(0, ...lines.map((l) => Math.max(similarity(n, l), ...l.split(/\s+/).filter((x) => x.length > 3).map((x) => similarity(n, x) * 0.9))));
  if (!nums.length) return { lang, nameGuess, cands: [], reason: 'No se ha leído el número de la carta (p. ej. 025/165).' };
  const allSets = await getSets(lang), tries = [];
  for (const n of nums) {
    const num = String(n.num);
    for (const st of allSets.filter((x) => x.cardCount?.official === n.total).slice(-12))
      for (const id of new Set([`${st.id}-${num}`, `${st.id}-${num.padStart(3, '0')}`])) tries.push(getCard(lang, id).then((c) => c && { c, w: n.w }).catch(() => null));
  }
  const found = (await Promise.all(tries)).filter(Boolean);
  const uniq = [...new Map(found.map((f) => [f.c.id, f])).values()];
  const scored = uniq.map((f, i) => ({ c: f.c, s: nameScore(f.c.name) + f.w + i * 0.0001 })).sort((x, y) => y.s - x.s);
  const num = String(nums[0].num), total = nums[0].total;
  return { lang, nameGuess, num, total, cands: scored.slice(0, 4), reason: scored.length ? '' : `Leído ${num}/${total}, pero no encuentro un set de ${total} cartas en ${LANGS[lang]?.name || lang}.` };
}

let scanCands = [];
function showScan(res) {
  scanCands = res.cands.map((x) => x.c);
  $('scanResults').innerHTML = scanCands.map((c, i) => `<li data-s="${i}"${i === 0 ? ' class="best"' : ''}>${c.image ? `<img src="${esc(imgUrl(c.image))}" alt="">` : '<img alt="">'}<div><div class="nm">${esc(c.name)}</div><div class="meta">${esc(c.set?.name)} · ${esc(c.localId)}/${esc(c.set?.cardCount?.official)}</div><div class="meta">${esc(LANGS[res.lang]?.name || res.lang)}</div></div><div class="val">${eur(pickPricing(c)?.trend)}</div></li>`).join('');
  scanCands.lang = res.lang;
}
async function doScan(source) {
  if (scanning) return; scanning = true; $('shootBtn').disabled = true; $('shootBtn').classList.add('busy');
  try {
    let card;
    if (source) card = cropCard(source, source.naturalWidth || source.width, source.naturalHeight || source.height, false);
    else { const v = $('video'); if (!stream || !v.videoWidth) { scanning = false; $('shootBtn').disabled = false; return startCam(true); } card = cropCard(v, v.videoWidth, v.videoHeight, true); }
    $('scanStatus').textContent = 'Leyendo…';
    const res = await identify(card);
    window.__lastScan = { lang: res.lang, name: res.nameGuess, num: res.num, total: res.total };
    showScan(res);
    const burst = $('burst').checked;
    if (!res.cands.length) { $('scanStatus').textContent = res.reason + ' Prueba con más luz, más cerca, o usa Añadir.'; return; }
    const top = res.cands[0];
    if (burst && (res.cands.length === 1 || top.s > 0.6)) {
      if (lastAdded.id === top.c.id && Date.now() - lastAdded.t < 8000) { $('scanStatus').textContent = 'Misma carta: pasa a la siguiente.'; return; }
      const it = itemFromCard(top.c, res.lang); S.items.push(it); lastAdded = { id: top.c.id, t: Date.now() };
      recordHistory(); await save(); render(); navigator.vibrate?.(60);
      $('scanStatus').textContent = `Añadida: ${it.name} (${it.localId}/${it.official}). Siguiente carta…`; toast(`${it.name} añadida`);
    } else if (res.cands.length === 1 || top.s > 0.6) { $('scanStatus').textContent = ''; openSheet(itemFromCard(top.c, res.lang), true); }
    else { $('scanStatus').textContent = 'Hay varias posibles: elige la tuya abajo'; $('scanResults').scrollIntoView({ behavior: 'smooth' }); }
  } catch (e) { console.error('scan', e); $('scanStatus').textContent = e.message === 'nocam' ? 'La cámara no está lista.' : 'No se pudo leer. Revisa la conexión e inténtalo de nuevo.'; }
  finally { scanning = false; $('shootBtn').disabled = false; $('shootBtn').classList.remove('busy'); }
}
$('shootBtn').onclick = () => doScan();
$('camOn').onclick = () => startCam(true);
$('photoInput2').onchange = (e) => $('photoInput').onchange(e);
$('photoInput').onchange = (e) => { const f = e.target.files[0]; if (!f) return; const img = new Image(); img.onload = () => { doScan(img); URL.revokeObjectURL(img.src); }; img.src = URL.createObjectURL(f); e.target.value = ''; };
$('scanResults').addEventListener('click', (e) => { const li = e.target.closest('li[data-s]'); if (li) openSheet(itemFromCard(scanCands[+li.dataset.s], scanCands.lang), true); });
$('burst').onchange = () => { clearInterval(burstTimer); burstTimer = $('burst').checked ? setInterval(() => !scanning && stream && doScan(), 1800) : null; if ($('burst').checked) getOcr(); };
$('scanLang').onchange = async () => { S.settings.scanLang = $('scanLang').value; await save(); };

// ---------- Navegación ----------
function show(view) {
  document.querySelectorAll('.view').forEach((v) => (v.hidden = v.id !== 'view-' + view));
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.view === view));
  if (view === 'scan') { startCam(); getOcr().then(() => { if (stream) $('scanStatus').textContent = 'Listo: encaja la carta en el marco y pulsa el botón amarillo'; }).catch(() => { $('scanStatus').textContent = 'No se pudo cargar el lector. Revisa la conexión.'; }); } else stopCam();
  if (view === 'sets') { initBulk(); renderSets(); }
  if (view === 'settings') renderSettings();
  if (view === 'collection') drawChart();
  scrollTo(0, 0);
}
$('tabs').onclick = (e) => { const b = e.target.closest('button[data-view]'); if (b) show(b.dataset.view); };
$('refreshBtn').onclick = () => refreshPrices(true);
['q', 'sort'].forEach((id) => $(id).addEventListener('input', render));
new ResizeObserver(() => drawChart()).observe($('chart'));
document.addEventListener('visibilitychange', () => { if (document.hidden) stopCam(); else if (!$('view-scan').hidden) startCam(); });

// ---------- Arranque ----------
(async () => {
  const saved = await store.get('state');
  if (saved) S = { ...S, ...saved, settings: { ...S.settings, ...saved.settings, cond: { ...COND_DEFAULT, ...(saved.settings?.cond || {}) } } };
  $('scanLang').innerHTML = langOptions(S.settings.scanLang); addLang = S.settings.scanLang; langChips($('addLangChips'), addLang);
  render();
  try { await navigator.storage?.persist?.(); } catch {}
  if (S.items.length && Date.now() - (S.lastRefresh || 0) > 20 * 3600e3) refreshPrices(false);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
