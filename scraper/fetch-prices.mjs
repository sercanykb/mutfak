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

let FAILS = 0;
async function post(path, body, tries = 3) {
  if (FAILS > 25) throw new Error('API art arda hata veriyor, şehir atlandı');
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(API + path, { method: 'POST', headers: HEAD, body: JSON.stringify(body) });
      if (r.ok) { FAILS = 0; return await r.json(); }
      console.warn(path, 'HTTP', r.status);
    } catch (e) { console.warn(path, e.message); }
    FAILS++; await sleep(3000 * (i + 1));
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

import { mkdir } from 'node:fs/promises';
const cfg = JSON.parse(await readFile('data/config.json', 'utf8'));
const products = JSON.parse(await readFile('data/products.json', 'utf8'));
const atDate = s => { const m = String(s || '').match(/(\d+)\.(\d+)\.(\d+)/); return m ? new Date(+m[3], m[2] - 1, +m[1]) : null; };
const MAXAGE = 7 * 864e5;
await mkdir('data/prices', { recursive: true });
const only = process.argv[2] ? process.argv[2].split(',') : null;

async function city(L) {
  FAILS = 0;
  const loc = { latitude: L.lat, longitude: L.lon, distance: L.distance || cfg.distance || 3 };
  const file = `data/prices/${L.key}.json`;
  const near = await post('/nearest', loc);
  if (!Array.isArray(near) || !near.length) throw new Error('Yakında şube bulunamadı');
  const depots = near.map(d => d.id);
  const depotInfo = Object.fromEntries(near.map(d => [d.id, { name: d.sellerName, dist: Math.round(d.distance || 0) }]));
  let prev = {};
  try { prev = JSON.parse(await readFile(file, 'utf8')).items || {}; } catch (e) {
    if (L.key === cfg.default) try { prev = JSON.parse(await readFile('data/prices.json', 'utf8')).items || {}; } catch (_) {}
  }
  const items = {}; let ok = 0;
  for (const p of products) {
    const inc = p.inc ? new RegExp(p.inc, 'iu') : null, exc = p.exc ? new RegExp(p.exc, 'iu') : null;
    const found = [];
    for (const kw of [].concat(p.q)) for (let page = 0; page < 3; page++) {
      let j;
      try { j = await post('/search', { keywords: kw, pages: page, size: 25, ...loc, depots }); }
      catch (e) { console.warn(L.key, p.id, e.message); break; }
      const c = j.content || [];
      for (const it of c) {
        const t = lc(it.title);
        if (p.cat && lc(it.main_category) !== lc(p.cat)) continue;
        if (inc && !inc.test(t)) continue;
        if (exc && exc.test(t)) continue;
        if (/mama|köpek|kedi|şampuan|deterjan|kozmetik/.test(t)) continue;
        const pkg = parseQty(it.title, it.refinedQuantityUnit, p.u);
        if (!pkg || pkg <= 0) continue;
        for (const d of it.productDepotInfoList || []) {
          if (!(d.price > 0)) continue;
          const dt = atDate(d.indexTime); if (dt && Date.now() - dt > MAXAGE) continue;
          found.push({ m: NAME[d.marketAdi] || d.marketAdi, t: it.title, pkg, p: d.price, d: (depotInfo[d.depotId] || {}).name || d.depotName, dist: (depotInfo[d.depotId] || {}).dist, at: d.indexTime, disc: !!d.discount });
        }
      }
      await sleep(400);
      if (c.length < 25) break;
    }
    const byM = {};
    for (const f of found) { const k = f.m + '|' + f.t; if (!byM[k] || f.p < byM[k].p) byM[k] = f; }
    const perMarket = {};
    for (const f of Object.values(byM)) (perMarket[f.m] = perMarket[f.m] || []).push(f);
    const out = [];
    for (const arr of Object.values(perMarket)) {
      arr.sort((a, b) => a.p / a.pkg - b.p / b.pkg);
      const seen = new Set();
      for (const f of arr) { if (seen.has(f.pkg)) continue; seen.add(f.pkg); out.push(f); if (seen.size >= 4) break; }
    }
    const prevOk = (prev[p.id] || []).filter(o => !o.est && (!inc || inc.test(lc(o.t))) && !(exc && exc.test(lc(o.t))));
    if (!out.length && prevOk.length) items[p.id] = prevOk.map(o => ({ ...o, stale: true }));
    else if (!out.length && p.est) items[p.id] = [{ m: 'Tahmini', t: 'Tahmini fiyat (yakın şubelerde listelenmiyor)', pkg: p.u === 'adet' ? 1 : 1000, p: p.est, est: true }];
    else items[p.id] = out;
    if (out.length) ok++;
  }
  if (ok < products.length * 0.5) throw new Error(`Sadece ${ok}/${products.length} ürün bulundu`);
  const counts = {};
  near.forEach(d => { const n = NAME[d.marketName] || d.marketName; counts[n] = (counts[n] || 0) + 1; });
  const data = JSON.stringify({ updated: new Date().toISOString(), source: 'marketfiyati.org.tr', loc: { key: L.key, label: L.label, ...loc }, depots: counts, items });
  await writeFile(file, data);
  if (L.key === cfg.default) await writeFile('data/prices.json', data);
  console.log(`${L.key}: ${ok}/${products.length} ürün, ${near.length} şube`);
  return { ok, depots: near.length };
}

// Sıralı çalış (API paralel isteği engelliyor). Her çalıştırmada varsayılan + en eski güncellenen 4 şehir.
let old = {}; try { old = Object.fromEntries(JSON.parse(await readFile('data/cities.json', 'utf8')).cities.map(c => [c.key, c])); } catch (e) {}
const PER = +(process.env.CITIES_PER_RUN || 4);
const others = cfg.locations.filter(l => l.key !== cfg.default).sort((a, b) => (old[a.key]?.updated || '').localeCompare(old[b.key]?.updated || ''));
const list = only ? cfg.locations.filter(l => only.includes(l.key)) : [cfg.locations.find(l => l.key === cfg.default), ...others.slice(0, PER)];
const res = {};
for (const L of list) {
  try { res[L.key] = await city(L); } catch (e) { console.warn('HATA', L.key, e.message); res[L.key] = { error: e.message }; await sleep(30000); }
}
const cities = cfg.locations.map(L => {
  const r = res[L.key];
  if (r && !r.error) return { key: L.key, label: L.label, lat: L.lat, lon: L.lon, updated: new Date().toISOString(), ok: r.ok, depots: r.depots };
  return old[L.key] || { key: L.key, label: L.label, lat: L.lat, lon: L.lon, updated: null };
});
await writeFile('data/cities.json', JSON.stringify({ default: cfg.default, cities }, null, 1));
const good = Object.values(res).filter(r => !r.error).length;
console.log(`Bitti: ${good}/${list.length} şehir`);
if (!good) process.exit(1);
