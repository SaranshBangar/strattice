const BASE = process.env.PROBE_URL || "https://www.strattice.in";
const GW_HEALTH =
  process.env.GW_HEALTH_URL ||
  "https://strattice-d1-gateway.stubby-by-bangar.workers.dev/health";
const CONCURRENCY = Number(process.env.PROBE_CONCURRENCY || 50);
const TOTAL_REQS = Number(process.env.PROBE_REQS || 300);

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

async function main() {
  const gwRes = await fetch(GW_HEALTH);
  const gwBody = await gwRes.text();
  if (gwRes.status !== 200) {
    throw new Error(`D1 Gateway /health returned ${gwRes.status}: ${gwBody}`);
  }
  console.log(`D1 Gateway /health: ${gwRes.status} ${gwBody.trim()}`);

  const routes = [
    "/",
    "/demo",
    "/api/candles?exchange=coindcx&pair=I-BTC_INR&interval=1d&limit=30",
    "/api/coin-logo?symbol=BTC",
    "/api/health",
  ];

  // Warm each route once so Vercel CDN edge cache fills cleanly before measuring HIT ratio.
  for (const r of routes) {
    await fetch(`${BASE}${r}`).then((res) => res.arrayBuffer());
  }

  let nextIdx = 0;
  const allLat = [];
  const statuses = {};
  const byRoute = {};

  async function worker() {
    while (true) {
      const i = nextIdx++;
      if (i >= TOTAL_REQS) return;
      const r = routes[i % routes.length];
      const t0 = performance.now();
      let code = 0;
      let cacheHdr = "";
      try {
        const res = await fetch(`${BASE}${r}`);
        await res.arrayBuffer();
        code = res.status;
        cacheHdr = res.headers.get("x-vercel-cache") || "";
      } catch {
        code = 599;
      }
      const dt = performance.now() - t0;
      allLat.push(dt);
      statuses[code] = (statuses[code] || 0) + 1;
      if (!byRoute[r]) {
        byRoute[r] = { count: 0, lat: [], statuses: {}, cache: {} };
      }
      byRoute[r].count++;
      byRoute[r].lat.push(dt);
      byRoute[r].statuses[code] = (byRoute[r].statuses[code] || 0) + 1;
      if (cacheHdr) {
        byRoute[r].cache[cacheHdr] = (byRoute[r].cache[cacheHdr] || 0) + 1;
      }
    }
  }

  const t0 = performance.now();
  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  const elapsedS = (performance.now() - t0) / 1000;
  allLat.sort((a, b) => a - b);

  const summary = {};
  for (const [k, v] of Object.entries(byRoute)) {
    v.lat.sort((a, b) => a - b);
    summary[k] = {
      count: v.count,
      statuses: v.statuses,
      x_vercel_cache: v.cache,
      p50_ms: Number(percentile(v.lat, 50).toFixed(1)),
      p95_ms: Number(percentile(v.lat, 95).toFixed(1)),
    };
  }

  const bad = Object.entries(statuses)
    .filter(([s]) => Number(s) >= 500 || Number(s) === 429)
    .reduce((acc, [, n]) => acc + n, 0);

  const report = {
    target: BASE,
    concurrency: CONCURRENCY,
    total_requests: TOTAL_REQS,
    elapsed_s: Number(elapsedS.toFixed(2)),
    rps: Number((TOTAL_REQS / elapsedS).toFixed(1)),
    statuses,
    p50_ms: Number(percentile(allLat, 50).toFixed(1)),
    p95_ms: Number(percentile(allLat, 95).toFixed(1)),
    p99_ms: Number(percentile(allLat, 99).toFixed(1)),
    routes: summary,
  };
  console.log("LIVE_PROBE_METRICS=" + JSON.stringify(report));
  if (bad > 0) {
    throw new Error(`Saw ${bad} error/rate-limited responses (5xx/429)`);
  }
  console.log("live production probe PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
