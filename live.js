// Tops up data.json from XO Football when the saved file is behind today,
// so the page is current even if the daily GitHub job runs late or not at all.
// If XO can't be reached, the page shows the saved file.
(() => {
  const DAY = 864e5;
  const iso = t => new Date(t).toISOString().slice(0, 10);
  const todayNY = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

  const query = (dates, filterDate) => new Promise((resolve, reject) => {
    const col = d => ({ column_id: 'player_keeptradecut_value', params: { date: d } });
    const id = 't' + Math.random().toString(36).slice(2);
    const payload = { request_id: id, params: { columns: dates.map(col), prefix_columns: ['player_name', 'player_position'],
      where: [{ column_id: 'player_position', params: {}, operator: 'IN', value: ['QB', 'RB', 'WR', 'TE'] },
        { ...col(filterDate), operator: '>', value: 0 }],
      sort: [], row_axes: [], row_grain: ['player'], limit: 2000, q: '', splits: [], offset: 0 }, ignore_cache: false };
    const ws = new WebSocket('wss://xo.football');
    const done = (fn, v) => { clearTimeout(timer); ws.close(); fn(v); };
    const timer = setTimeout(() => done(reject, new Error('timeout')), 8000);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'DATA_VIEW_REQUEST', payload }));
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (!/DATA_VIEW_(RESULT|ERROR)/.test(m.type)) return;
      m.payload.result ? done(resolve, m.payload.result) : done(reject, new Error(m.payload.error));
    };
    ws.onerror = () => done(reject, new Error('socket'));
  });

  async function topUp(data, today = todayNY()) {
    const last = data.dates.at(-1);
    if (last >= today) return data;
    // Re-read the last two saved days too, plus everything missing since.
    const want = [];
    for (let t = Date.parse(data.dates.at(-2)); iso(t) <= today && want.length < 45; t += DAY) want.push(iso(t));
    const picks = [...new Set([want[0], want[want.length >> 1], want.at(-2), want.at(-1)])];
    const rows = new Map();
    for (const list of await Promise.all(picks.map(d => query(want, d)))) for (const r of list) rows.set(r.pid, r);

    const dates = data.dates.slice();
    const series = new Map(data.players.map(p => {
      const vals = []; let v = 0;
      p.d.forEach((x, i) => { v += x; vals[p.s + i] = v; });
      return [p.id, { p, vals }];
    }));
    want.forEach((date, j) => {
      const key = 'player_keeptradecut_value_' + j;
      const have = [...rows.values()].filter(r => r[key] > 0);
      if (have.length < 200) return; // not posted yet (or a bad reply): leave it alone
      let i = dates.indexOf(date);
      if (i < 0) { while (dates.at(-1) < date) dates.push(iso(Date.parse(dates.at(-1)) + DAY)); i = dates.length - 1; }
      for (const s of series.values()) s.vals[i] = 0;
      for (const r of have) {
        if (!series.has(r.pid)) series.set(r.pid, { vals: [], p: { id: r.pid, n: `${r.first_name} ${r.last_name}`,
          p: r.nfl_primary_position_group_0 || r.nfl_primary_position_group, t: '', a: null } });
        series.get(r.pid).vals[i] = r[key];
      }
    });

    const players = [];
    for (const { p, vals } of series.values()) {
      const full = Array.from(dates, (_, i) => vals[i] || 0);
      const s = full.findIndex(Boolean);
      if (s < 0) continue;
      let e = full.length - 1; while (!full[e]) e--;
      let prev = 0;
      const d = full.slice(s, e + 1).map(v => { const x = v - prev; prev = v; return x; });
      players.push({ ...p, s, d });
    }
    return { ...data, updated: dates.at(-1) > last ? today : data.updated, dates, players };
  }

  globalThis.TTLive = { topUp };

  if (typeof document === 'undefined') return;
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const res = await realFetch(input, init);
    if (input !== 'data.json' || !res.ok) return res;
    const saved = await res.clone().json();
    try { return new Response(JSON.stringify(await topUp(saved)), { headers: { 'Content-Type': 'application/json' } }); }
    catch (err) { console.warn('Live update skipped:', err.message); return res; }
  };
})();
