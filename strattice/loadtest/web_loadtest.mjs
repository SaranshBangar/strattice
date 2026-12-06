import { createCipheriv, createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

const REPO = path.resolve(import.meta.dirname, "..", "..");
const WEB_DIR = path.join(REPO, "strattice", "web");
const SCHEMA_PATH = path.join(REPO, "strattice", "db", "schema.sql");

const USERS = Number(process.env.LOADTEST_USERS || 2000);
const ACTIVE_POOL = Number(process.env.LOADTEST_ACTIVE_POOL || 1500);
const TOTAL_REQS = Number(process.env.LOADTEST_REQS || 3000);
const CONCURRENCY = Number(process.env.LOADTEST_CONCURRENCY || 100);
const PORT = Number(process.env.LOADTEST_PORT || 3199);

const SECRET = "loadtest-better-auth-secret-32chars-min";
const MASTER_KEY_B64 = randomBytes(32).toString("base64");

function encryptCred(plaintext, keyBuf) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBuf, iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64")}:${enc.toString("base64")}:${tag.toString("base64")}`;
}

function signCookie(token) {
  const sig = createHmac("sha256", SECRET).update(token).digest("base64");
  return encodeURIComponent(`${token}.${sig}`);
}

function seedDatabase(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec("pragma journal_mode = wal");
  db.exec("pragma synchronous = normal");
  db.exec(fs.readFileSync(SCHEMA_PATH, "utf8"));

  const nowS = Math.floor(Date.now() / 1000);
  const expS = nowS + 86400 * 7;
  const periodEnd = nowS + 86400 * 30;
  const keyBuf = Buffer.from(MASTER_KEY_B64, "base64");
  const akEnc = encryptCred("demo_key", keyBuf);
  const skEnc = encryptCred("demo_secret", keyBuf);

  const templates = [
    "bb_breakout",
    "donchian_trend",
    "tsmom",
    "momentum",
    "squeeze_breakout",
    "supertrend_breakout",
  ];
  const pairsCdx = ["I-BTC_INR", "I-ETH_INR", "I-SOL_INR", "I-XRP_INR", "I-BNB_INR", "I-DOGE_INR"];
  const pairsBin = ["B-BTC_USDT", "B-ETH_USDT", "B-SOL_USDT", "B-XRP_USDT", "B-BNB_USDT", "B-DOGE_USDT"];

  const insUser = db.prepare(
    "insert into user(id,name,email,emailVerified,createdAt,updatedAt) values (?,?,?,?,?,?)",
  );
  const insSess = db.prepare(
    "insert into session(id,userId,token,expiresAt,createdAt,updatedAt) values (?,?,?,?,?,?)",
  );
  const insSub = db.prepare(
    "insert into subscriptions(user_id,tier,status,period_end) values (?,?,?,?)",
  );
  const insCred = db.prepare(
    "insert into exchange_credentials(user_id,api_key_enc,secret_enc,exchange) values (?,?,?,?)",
  );
  const insBot = db.prepare(
    "insert into bot_state(user_id,active,live,last_heartbeat) values (?,?,?,?)",
  );
  const insPref = db.prepare(
    "insert into notification_prefs(user_id,currency,stat_window,allow_shorting) values (?,?,?,?)",
  );
  const insStrat = db.prepare(
    "insert into user_strategies(id,user_id,template,market,enabled,weight,position) values (?,?,?,?,?,?,?)",
  );
  const insTrade = db.prepare(
    "insert into trades(id,user_id,client_order_id,strategy,market,side,qty,price,notional,status,dry_run,realized_pnl,tds,ts) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  const insSnap = db.prepare(
    "insert into equity_snapshots(user_id,equity,free,unrealized_pnl,realized_today,trades_today,ts) values (?,?,?,?,?,?,?)",
  );
  const insPos = db.prepare(
    "insert into positions(user_id,strategy,market,qty,avg_price,peak_price,entry_ts,dry_run) values (?,?,?,?,?,?,?,?)",
  );

  const tokens = [];
  db.exec("begin");
  try {
    for (let i = 0; i < USERS; i++) {
      const uid = `web_u_${String(i).padStart(5, "0")}`;
      const email = i === 0 ? "admin0@loadtest.local" : `user${i}@loadtest.local`;
      const isBin = i % 3 === 0;
      const ex = isBin ? "binance" : "coindcx";
      const tier = i % 5 === 0 ? "max" : i % 2 === 0 ? "pro" : "free";
      insUser.run(uid, `User ${i}`, email, 1, nowS, nowS);
      const tok = `tok_${uid}_${randomBytes(8).toString("hex")}`;
      insSess.run(`sess_${i}`, uid, tok, expS, nowS, nowS);
      tokens.push({ uid, token: tok, cookie: `better-auth.session_token=${signCookie(tok)}` });
      insSub.run(uid, tier, "active", periodEnd);
      insCred.run(uid, akEnc, skEnc, ex);
      insBot.run(uid, 1, 0, nowS);
      insPref.run(uid, ex === "binance" ? "USDT" : "INR", "1d", isBin ? 1 : 0);

      const pairs = isBin ? pairsBin : pairsCdx;
      const nStrats = i < 1000 ? 3 : 2; // 2000 + 1000 = 3000+ up to 5000 strategies
      for (let s = 0; s < nStrats; s++) {
        const sid = `st_${i}_${s}`;
        const mkt = pairs[(i + s) % pairs.length];
        insStrat.run(sid, uid, templates[(i + s) % templates.length], mkt, 1, Number((1 / nStrats).toFixed(4)), s);
        if (s === 0 && i % 4 === 0) {
          insPos.run(uid, sid, mkt, 0.05, 50000, 51000, nowS * 1000, 1);
        }
      }

      // 50 trades/user -> 100,000 rows
      for (let t = 0; t < 50; t++) {
        const tsIso = new Date((nowS - (50 - t) * 3600) * 1000).toISOString();
        insTrade.run(
          `tr_${i}_${t}`,
          uid,
          `coid_${i}_${t}`,
          `st_${i}_0`,
          pairs[0],
          t % 2 === 0 ? "buy" : "sell",
          0.1,
          50000,
          5000,
          "dry_run",
          1,
          t % 2 === 1 ? 125.5 : 0,
          0,
          tsIso,
        );
      }

      // 100 equity_snapshots/user -> 200,000 rows
      for (let e = 0; e < 100; e++) {
        const tsIso = new Date((nowS - (100 - e) * 900) * 1000).toISOString();
        insSnap.run(uid, 100000 + e * 50, 90000 + e * 40, e * 10, 125.5, 2, tsIso);
      }
    }
    db.exec("commit");
  } catch (err) {
    db.exec("rollback");
    throw err;
  }
  db.close();
  return tokens;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

function getRssMb(pid) {
  return new Promise((resolve) => {
    if (os.platform() === "win32") {
      const ps = spawn("powershell.exe", [
        "-NoProfile",
        "-Command",
        `(Get-Process -Id ${pid} -ErrorAction SilentlyContinue).PeakWorkingSet64`,
      ]);
      let out = "";
      ps.stdout.on("data", (d) => (out += d.toString()));
      ps.on("close", () => {
        const bytes = Number(out.trim());
        resolve(Number.isFinite(bytes) && bytes > 0 ? bytes / (1024 * 1024) : 0);
      });
    } else {
      resolve(0);
    }
  });
}

async function waitForServer(baseUrl) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.status === 200) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("Timed out waiting for next start on " + baseUrl);
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "strattice_web_lt_"));
  const dbPath = path.join(tmpDir, "loadtest.sqlite");
  const baseUrl = `http://127.0.0.1:${PORT}`;
  let server = null;

  try {
    console.log(`Seeding ${USERS} users, 100k trades, 200k equity_snapshots into ${dbPath}...`);
    const tSeed = performance.now();
    const tokens = seedDatabase(dbPath);
    console.log(`Seeded in ${((performance.now() - tSeed) / 1000).toFixed(2)}s`);

    const env = { ...process.env };
    delete env.D1_GATEWAY_URL;
    delete env.D1_GATEWAY_TOKEN;
    delete env.CF_ACCOUNT_ID;
    delete env.CF_D1_DATABASE_ID;
    delete env.CF_API_TOKEN;
    env.NODE_ENV = "production";
    env.D1_LOCAL_PATH = dbPath;
    env.BETTER_AUTH_SECRET = SECRET;
    env.BETTER_AUTH_URL = baseUrl;
    env.NEXT_PUBLIC_APP_URL = baseUrl;
    env.ADMIN_EMAILS = "admin0@loadtest.local";
    env.ENCRYPTION_MASTER_KEY = MASTER_KEY_B64;

    const nextBin = path.join(WEB_DIR, "node_modules", "next", "dist", "bin", "next");
    server = spawn(process.execPath, [nextBin, "start", "-p", String(PORT), "-H", "127.0.0.1"], {
      cwd: WEB_DIR,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let srvStderr = "";
    server.stderr.on("data", (d) => {
      srvStderr += d.toString();
    });

    await waitForServer(baseUrl);

    // Smoke-verify authenticated SSR routes return 200 (not 307 redirect to /sign-in).
    const smokeDash = await fetch(`${baseUrl}/dashboard`, {
      headers: { Cookie: tokens[1].cookie },
      redirect: "manual",
    });
    if (smokeDash.status !== 200) {
      throw new Error(`Smoke /dashboard expected 200, got ${smokeDash.status} (${smokeDash.headers.get("location")})\n${srvStderr}`);
    }
    const smokeAdmin = await fetch(`${baseUrl}/admin`, {
      headers: { Cookie: tokens[0].cookie },
      redirect: "manual",
    });
    if (smokeAdmin.status !== 200) {
      throw new Error(`Smoke /admin expected 200, got ${smokeAdmin.status} (${smokeAdmin.headers.get("location")})\n${srvStderr}`);
    }
    console.log("Smoke check OK: /dashboard=200, /admin=200");

    const routes = [
      { path: "/", auth: false },
      { path: "/demo", auth: false },
      { path: "/dashboard", auth: true },
      { path: "/strategies", auth: true },
      { path: "/account", auth: true },
      { path: "/settings", auth: true },
      { path: "/billing", auth: true },
      { path: "/admin", admin: true },
      { path: "/api/health", auth: false },
      { path: "/api/candles?exchange=coindcx&pair=I-BTC_INR&interval=1d&limit=30", auth: true },
      { path: "/api/coin-logo?symbol=BTC", auth: false },
    ];

    const latencies = [];
    const byRoute = {};
    const statusCounts = {};
    const uniqueUsersSeen = new Set();
    let idx = 0;
    let authSeq = 0;
    const tStart = performance.now();

    async function worker() {
      while (true) {
        const cur = idx++;
        if (cur >= TOTAL_REQS) return;
        const r = routes[cur % routes.length];
        const headers = {};
        if (r.admin) {
          headers.Cookie = tokens[0].cookie;
          uniqueUsersSeen.add(tokens[0].uid);
        } else if (r.auth) {
          const uIdx = 1 + (authSeq++ % ACTIVE_POOL);
          headers.Cookie = tokens[uIdx].cookie;
          uniqueUsersSeen.add(tokens[uIdx].uid);
        }
        const t0 = performance.now();
        let code = 0;
        try {
          const resp = await fetch(`${baseUrl}${r.path}`, { headers, redirect: "manual" });
          await resp.arrayBuffer();
          code = resp.status;
        } catch {
          code = 599;
        }
        const dt = performance.now() - t0;
        latencies.push(dt);
        statusCounts[code] = (statusCounts[code] || 0) + 1;
        const key = r.path.split("?")[0];
        if (!byRoute[key]) byRoute[key] = { count: 0, lat: [], statuses: {} };
        byRoute[key].count++;
        byRoute[key].lat.push(dt);
        byRoute[key].statuses[code] = (byRoute[key].statuses[code] || 0) + 1;
      }
    }

    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
    const elapsedS = (performance.now() - tStart) / 1000;
    const peakRssMb = await getRssMb(server.pid);
    latencies.sort((a, b) => a - b);

    const routeSummary = {};
    for (const [k, v] of Object.entries(byRoute)) {
      v.lat.sort((a, b) => a - b);
      routeSummary[k] = {
        count: v.count,
        statuses: v.statuses,
        p50_ms: Number(percentile(v.lat, 50).toFixed(1)),
        p95_ms: Number(percentile(v.lat, 95).toFixed(1)),
      };
    }

    const errors5xx = Object.entries(statusCounts)
      .filter(([s]) => Number(s) >= 500)
      .reduce((acc, [, n]) => acc + n, 0);

    const report = {
      db_users: USERS,
      unique_virtual_users: uniqueUsersSeen.size,
      total_requests: TOTAL_REQS,
      concurrency: CONCURRENCY,
      elapsed_s: Number(elapsedS.toFixed(2)),
      rps: Number((TOTAL_REQS / elapsedS).toFixed(1)),
      status_counts: statusCounts,
      errors_5xx: errors5xx,
      p50_ms: Number(percentile(latencies, 50).toFixed(1)),
      p95_ms: Number(percentile(latencies, 95).toFixed(1)),
      p99_ms: Number(percentile(latencies, 99).toFixed(1)),
      server_peak_rss_mb: Number(peakRssMb.toFixed(1)),
      routes: routeSummary,
    };
    console.log("WEB_LOADTEST_METRICS=" + JSON.stringify(report));
    if (errors5xx > 0) {
      throw new Error(`Encountered ${errors5xx} 5xx responses!\n${srvStderr}`);
    }
    console.log("web loadtest PASSED");
  } finally {
    if (server) {
      server.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 400));
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
