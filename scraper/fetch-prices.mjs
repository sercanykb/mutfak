// marketfiyati.org.tr'den yakındaki şubelerin fiyatlarını çeker -> data/prices.json
// Bağımlılık yok. Node 20+.  Çalıştır: node scraper/fetch-prices.mjs
import { readFile, writeFile } from 'node:fs/promises';

const API = 'https://api.marketfiyati.org.tr/api/v2';
const HEAD = {
  'Content-Type': 'application/json',
  'Accept': 'application/json, text/plain, */*',
  'Origin': 'https://marketfiyati.org.tr',
  'Referer': 'https://marketfiyati.org.tr/',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const lc = s => String(s || '').toLocaleLowerCase('tr');

async function post(path, body, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(API + path, { method: 'POST', headers: HEAD, body: JSON.stringify(body) });
      if (r.ok) return await r.json();
      console.warn(path, 'HTTP', r.status);
    } catch (e) { console.warn(path, e.message); }
    await sleep(1500 * (i + 1));
  }
  throw new Error('İstek başarısız: ' + path);
}

// Başlıktan paket içeriğini ürün birimine (g / ml / adet) çevir
function parseQty(title, refined, unit) {
  const t = lc(title).replace(/,/g, '.');
  const multi = t.match(/(\d+)\s*x\s*(\d+(?:\.\d+)?)\s*(kg|gr|g|lt|l|ml|cl)\b/);
  const one = t.match(/(\d+(?:\.\d+)?)\s*(kg|gr|g|lt|l|ml|cl|adet)\b/) || lc(refined).replace(/,/g, '.').match(/(\d+(?:\.\d+)?)\s*(kg|gr|g|lt|l|ml|cl|adet)\b/);
  const li = t.match(/(\d+)\s*'?\s*(li|lı|lu|lü)\b/);
  const conv = (n, u) => ({ kg: [n * 1000, 'g'], gr: [n, 'g'], g: [n, 'g'], lt: [n * 1000, 'ml'], l: [n * 1000, 'ml'], ml: [n, 'ml'], cl: [n * 10, 'ml'], adet: [n, 'adet'] }[u]);
  let q = null;
  if (multi) q = conv(+multi[1] * +multi[2], multi[3]);
  else if (one) q = conv(+one[1], one[2]);
  if (unit === 'adet') {
    if (one && one[2] === 'adet') return +one[1];
    if (li) return +li[1];
    if (!one) return 1;            // "Ekmek" gibi tekil ürünler
    return null;
  }
  if (q && q[1] === unit) return q[0];
  return null;
}

const NAME = { bim: 'BİM', a101: 'A101', sok: 'ŞOK', migros: 'Migros', carrefour: 'CarrefourSA', tarim_kredi: 'Tarım Kredi', hakmar: 'Hakmar' };

const cfg = JSON.parse(await readFile('data/config.json', 'utf8'));
const products = JSON.parse(await readFile('data/products.json', 'utf8'));
const loc = { latitude: cfg.latitude, longitude: cfg.longitude, distance: cfg.distance || 3 };

const near = await post('/nearest', loc);
if (!Array.isArray(near) || !near.length) throw new Error('Yakında şube bulunamadı');
const depots = near.map(d => d.id);
const depotInfo = Object.fromEntries(near.map(d => [d.id, { name: d.sellerName, dist: Math.round(d.distance || 0) }]));
console.log('Şube:', near.length, [...new Set(near.map(d => d.marketName))].join(', '));

let prev = {};
try { prev = JSON.parse(await readFile('data/prices.json', 'utf8')).items || {}; } catch (e) {}
const atDate = s => { const m = String(s || '').match(/(\d+)\.(\d+)\.(\d+)/); return m ? new Date(+m[3], m[2] - 1, +m[1]) : null; };
const MAXAGE = 7 * 864e5;
const items = {};
let ok = 0;
for (const p of products) {
  const inc = p.inc ? new RegExp(p.inc, 'iu') : null, exc = p.exc ? new RegExp(p.exc, 'iu') : null;
  const found = [];
  for (const kw of [].concat(p.q)) for (let page = 0; page < 3; page++) {
    let j;
    try { j = await post('/search', { keywords: kw, pages: page, size: 25, ...loc, depots }); }
    catch (e) { console.warn(p.id, e.message); break; }
    const c = j.content || [];
    for (const it of c) {
      const t = lc(it.title);
      if (p.cat && lc(it.main_category) !== lc(p.cat)) continue;
      if (inc && !inc.test(t)) continue;
      if (exc && exc.test(t)) continue;
      if (/mama|köpek|kedi|şampuan|deterjan|kozmetik/.test(t)) continue;   // gıda dışı
      const pkg = parseQty(it.title, it.refinedQuantityUnit, p.u);
      if (!pkg || pkg <= 0) continue;
      for (const d of it.productDepotInfoList || []) {
        if (!(d.price > 0)) continue;
        const dt = atDate(d.indexTime); if (dt && Date.now() - dt > MAXAGE) continue;   // 7 günden eski şube fiyatını alma
        found.push({ m: NAME[d.marketAdi] || d.marketAdi, t: it.title, pkg, p: d.price, d: (depotInfo[d.depotId] || {}).name || d.depotName, dist: (depotInfo[d.depotId] || {}).dist, at: d.indexTime, disc: !!d.discount });
      }
    }
    await sleep(350);
    if (c.length < 25) break;
  }
  // market başına: aynı üründe en ucuz şube, sonra birim fiyata göre farklı paket boyutlarından en iyi 4
  const byM = {};
  for (const f of found) {
    const k = f.m + '|' + f.t;
    if (!byM[k] || f.p < byM[k].p) byM[k] = f;
  }
  const perMarket = {};
  for (const f of Object.values(byM)) (perMarket[f.m] = perMarket[f.m] || []).push(f);
  const out = [];
  for (const arr of Object.values(perMarket)) {
    arr.sort((a, b) => a.p / a.pkg - b.p / b.pkg);
    const seen = new Set();
    for (const f of arr) { if (seen.has(f.pkg)) continue; seen.add(f.pkg); out.push(f); if (seen.size >= 4) break; }
  }
  const prevOk = (prev[p.id] || []).filter(o => !o.est && (!inc || inc.test(lc(o.t))) && !(exc && exc.test(lc(o.t))));
  if (!out.length && prevOk.length) { items[p.id] = prevOk.map(o => ({ ...o, stale: true })); console.log(p.id, 'bugün bulunamadı, önceki fiyat korundu'); }
  else if (!out.length && p.est) items[p.id] = [{ m: 'Tahmini', t: 'Tahmini fiyat (yakın şubelerde listelenmiyor)', pkg: p.u === 'adet' ? 1 : 1000, p: p.est, est: true }];
  else items[p.id] = out;
  if (out.length) ok++;
  console.log(p.id.padEnd(12), out.length ? out.length + ' seçenek, en ucuz ' + Math.min(...out.map(o => o.p / o.pkg * (p.u === 'adet' ? 1 : 1000))).toFixed(2) + ' TL/' + (p.u === 'adet' ? 'adet' : p.u === 'g' ? 'kg' : 'L') : 'BULUNAMADI');
}

if (ok < products.length * 0.5) throw new Error(`Sadece ${ok}/${products.length} ürün bulundu, dosya güncellenmedi`);
const counts = {};
near.forEach(d => { const n = NAME[d.marketName] || d.marketName; counts[n] = (counts[n] || 0) + 1; });
await writeFile('data/prices.json', JSON.stringify({ updated: new Date().toISOString(), source: 'marketfiyati.org.tr', loc: { label: cfg.label, ...loc }, depots: counts, items }));
console.log(`Bitti: ${ok}/${products.length} ürün`);
