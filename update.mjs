// Refresh the trade calculator's values from XO Football (public data-view socket).
// Usage: node tools-data/update.mjs   (run from the project root; adds missing dates, refreshes the last 3)
import fs from 'fs';
const OUT = process.env.OUT || 'src/data.json';
function q(columns, extra = {}) {
  return new Promise((res, rej) => {
    const id = 't' + Math.random().toString(36).slice(2);
    const payload = { request_id: id, params: { columns, prefix_columns: ['player_name', 'player_position'],
      where: [], sort: [{ column_id: 'player_keeptradecut_value', desc: true, column_index: 0 }],
      row_axes: [], row_grain: ['player'], limit: 2000, q: '', splits: [], offset: 0, ...extra }, ignore_cache: false };
    const ws = new WebSocket('wss://xo.football', { headers: { Origin: 'https://xo.football' } });
    const t = setTimeout(() => { ws.close(); rej(new Error('timeout')); }, 60000);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'DATA_VIEW_REQUEST', payload }));
    ws.onmessage = e => { const m = JSON.parse(e.data); if (!/DATA_VIEW_(RESULT|ERROR)/.test(m.type)) return; clearTimeout(t); ws.close(); m.payload.result ? res(m.payload.result) : rej(new Error(m.payload.error)); };
    ws.onerror = () => { clearTimeout(t); rej(new Error('socket')); };
  });
}
const retry = async f => { for (let i = 0; ; i++) { try { return await f(); } catch (e) { if (i >= 3) throw e; await new Promise(r => setTimeout(r, 3000 * (i + 1))); } } };
const col = d => ({ column_id: 'player_keeptradecut_value', params: { date: d } });
const iso = d => d.toISOString().slice(0, 10);
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

const old = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT)) : null;
const series = new Map(); // pid -> Map(date -> value)
const meta = new Map();
let have = [];
if (old) {
  have = old.dates;
  for (const p of old.players) {
    meta.set(p.id, p);
    const m = new Map(); let v = 0;
    p.d.forEach((x, i) => { v += x; if (v) m.set(old.dates[p.s + i], v); });
    series.set(p.id, m);
  }
}
const all = []; for (let t = Date.parse('2020-04-01'); iso(new Date(t)) <= today; t += 864e5) all.push(iso(new Date(t)));
const done = new Set(have.slice(0, -3));
const need = all.filter(d => !done.has(d));
const t0 = Date.now(); let last = '';
for (let i = 0; i < need.length; i += 30) {
  if (Date.now() - t0 > 85000) break;
  const ds = need.slice(i, i + 30);
  const fetched = new Map();
  for (const k of [...new Set([0, ds.length >> 1, ds.length - 1])]) {
    const rows = await retry(() => q(ds.map(col), { where: [{ column_id: 'player_position', params: {}, operator: 'IN', value: ['QB', 'RB', 'WR', 'TE'] }, { ...col(ds[k]), operator: '>', value: 0 }] }));
    for (const r of rows) fetched.set(r.pid, r);
  }
  for (const d of ds) for (const m of series.values()) m.delete(d);
  for (const [pid, r] of fetched) {
    if (!series.has(pid)) series.set(pid, new Map());
    ds.forEach((d, j) => { const v = r['player_keeptradecut_value_' + j]; if (v > 0) series.get(pid).set(d, v); });
    const prev = meta.get(pid) || {};
    meta.set(pid, { ...prev, id: pid, n: `${r.first_name} ${r.last_name}`, p: r.nfl_primary_position_group_0 || r.nfl_primary_position_group });
  }
  last = ds.at(-1);
  process.stdout.write(`${ds[0]} ${fetched.size}; `);
}
// current team and age
const ids = new Set(series.keys());
for (let off = 0; off < 20000; off += 2000) {
  const rows = await retry(() => q(['player_nfl_teams', 'player_age', 'player_pff_id'], { offset: off, sort: [], where: [{ column_id: 'player_position', params: {}, operator: 'IN', value: ['QB', 'RB', 'WR', 'TE'] }] }));
  for (const r of rows) if (ids.has(r.pid)) Object.assign(meta.get(r.pid), { t: r.player_nfl_teams_0 || '', a: r.age_0 ? Math.round(r.age_0 * 100) / 100 : null, ad: today, pff: r.pff_player_id_0 });
  if (rows.length < 2000) break;
}
// team going into each past season, from the KTC History site data
const H = await (await fetch('https://raw.githubusercontent.com/CPLANT14/ktc-history/main/data.json')).json();
const hist = new Map(), names = new Map();
for (const row of H.rows) { const r = Object.fromEntries(H.cols.map((c, i) => [c, row[i]])); if (r.year >= 2020 && r.pff_id) { if (!hist.has(String(r.pff_id))) hist.set(String(r.pff_id), {}); hist.get(String(r.pff_id))[r.year] = r.team; names.set(String(r.pff_id), r.name); } }

const upto = need.length && last < need.at(-1) ? all.filter(d => d <= last) : all;
if (upto !== all) console.log('\nPARTIAL, run again');
let dates = upto.slice(upto.findIndex(d => [...series.values()].some(m => m.has(d))));
while (dates.length && ![...series.values()].some(m => m.has(dates.at(-1)))) dates.pop();
const players = [];
for (const [pid, m] of series) {
  if (!m.size) continue;
  const vals = dates.map(d => m.get(d) || 0);
  const s = vals.findIndex(Boolean); let e = vals.length - 1; while (!vals[e]) e--;
  let prev = 0; const d = vals.slice(s, e + 1).map(v => { const x = v - prev; prev = v; return x; });
  const { id, n, p, t, a, ad, pff } = meta.get(pid);
  players.push({ id, n: (names.get(String(pff)) || n).replace('Devon Achane', "De'Von Achane"), p, t, a, ad, pff, th: hist.get(String(pff)), s, d });
}
fs.writeFileSync(OUT, JSON.stringify({ updated: today, dates, players }));
console.log(`\n${players.length} players, ${dates.length} dates ${dates[0]}..${dates.at(-1)}, ${(fs.statSync(OUT).size / 1e6).toFixed(1)} MB`);
