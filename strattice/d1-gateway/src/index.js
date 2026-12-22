const MAX_BODY_BYTES = 512 * 1024;
const MAX_PARAMS = 100;
const MAX_BATCH = 50;
const BACKUP_RETENTION_DAYS = 30;
const DEFAULT_WORKER_TICK_URL =
  "https://strattice-worker-saransh-bangar.vercel.app/api/tick";
const BACKUP_TABLES = [
  "user",
  "subscriptions",
  "exchange_credentials",
  "user_strategies",
  "bot_state",
  "positions",
  "trades",
  "coupons",
  "coupon_redemptions",
  "referrals",
  "billing_events",
  "notification_prefs",
  "supervisor_control",
];

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function normalizeParam(v) {
  if (v === undefined) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  return v;
}

async function authorized(request, expected) {
  if (!expected) return false;
  const auth = request.headers.get("authorization") || "";
  if (!auth.startsWith("Bearer ")) return false;
  const supplied = auth.slice(7).trim();
  if (!supplied) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(supplied)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(new Uint8Array(a), new Uint8Array(b));
}

async function readJsonBody(request, allowEmpty = false) {
  const cl = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(cl) && cl > MAX_BODY_BYTES) {
    throw Object.assign(new Error("request body too large"), { status: 413 });
  }
  const buf = await request.arrayBuffer();
  if (buf.byteLength > MAX_BODY_BYTES) {
    throw Object.assign(new Error("request body too large"), { status: 413 });
  }
  if (buf.byteLength === 0 && allowEmpty) return {};
  return JSON.parse(new TextDecoder().decode(buf));
}

function bindStmt(db, item) {
  if (!item || typeof item.sql !== "string" || !item.sql.trim()) {
    throw Object.assign(new Error("missing sql"), { status: 400 });
  }
  const params = Array.isArray(item.params) ? item.params : [];
  if (params.length > MAX_PARAMS) {
    throw Object.assign(new Error(`too many params (${params.length} > ${MAX_PARAMS})`), {
      status: 400,
    });
  }
  const stmt = db.prepare(item.sql);
  return params.length ? stmt.bind(...params.map(normalizeParam)) : stmt;
}

async function logOpsError(env, source, level, message, meta = null) {
  const nowS = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    "insert into ops_errors(id, source, level, message, meta_json, created_at) values (?, ?, ?, ?, ?, ?)",
  )
    .bind(
      crypto.randomUUID(),
      source,
      level,
      String(message).slice(0, 400),
      meta ? JSON.stringify(meta).slice(0, 1000) : null,
      nowS,
    )
    .run();
}

async function notifyOpsEmail(env, payload) {
  try {
    const r = await fetch("https://www.strattice.in/api/internal/ops-alert", {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.GATEWAY_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
    if (r.ok) return;
  } catch {
    // Web app may itself be down; fall back to direct Brevo/Resend if configured on the Worker.
  }

  if (!env.OPS_EMAIL_API_KEY || !env.OPS_ALERT_EMAIL) return;
  const fromEmail = env.OPS_FROM_EMAIL || env.OPS_ALERT_EMAIL;
  const subject = `[Strattice Ops] ${String(payload.status || "error").toUpperCase()}: ${payload.key}`;
  const text = `${subject}\n\n${payload.message}\n\nTime: ${new Date().toUTCString()}`;
  try {
    if (String(env.OPS_EMAIL_API_KEY).startsWith("xkeysib-")) {
      await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: {
          "api-key": env.OPS_EMAIL_API_KEY,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          sender: { name: "Strattice Ops", email: fromEmail },
          to: [{ email: env.OPS_ALERT_EMAIL }],
          subject,
          textContent: text,
        }),
        signal: AbortSignal.timeout(5000),
      });
      return;
    }
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.OPS_EMAIL_API_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: `Strattice Ops <${fromEmail}>`,
        to: [env.OPS_ALERT_EMAIL],
        subject,
        text,
      }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Email delivery failure must never break watchdog execution.
  }
}

async function updateAlertState(env, key, ok, message) {
  const nowS = Math.floor(Date.now() / 1000);
  const prev = await env.DB.prepare(
    "select status, fail_count, last_alert_at from ops_alerts where key = ?",
  )
    .bind(key)
    .first();

  const prevStatus = prev?.status ?? "ok";
  const prevFails = Number(prev?.fail_count ?? 0);
  const lastAlertAt = Number(prev?.last_alert_at ?? 0);

  if (ok) {
    await env.DB.prepare(
      `insert into ops_alerts(key, status, fail_count, last_alert_at, last_message, updated_at)
       values (?, 'ok', 0, ?, ?, ?)
       on conflict(key) do update set status='ok', fail_count=0, last_message=excluded.last_message, updated_at=excluded.updated_at`,
    )
      .bind(key, lastAlertAt, message, nowS)
      .run();
    if (prevStatus === "down") {
      await logOpsError(env, "watchdog", "info", `${key} recovered: ${message}`);
      await notifyOpsEmail(env, { key, status: "recovered", message });
    }
    return { status: "ok", failCount: 0, message };
  }

  const nextFails = prevFails + 1;
  const shouldAlert = nextFails >= 2 && nowS - lastAlertAt >= 1800;
  const nextStatus = nextFails >= 2 ? "down" : "degraded";
  const nextAlertAt = shouldAlert ? nowS : lastAlertAt;

  await env.DB.prepare(
    `insert into ops_alerts(key, status, fail_count, last_alert_at, last_message, updated_at)
     values (?, ?, ?, ?, ?, ?)
     on conflict(key) do update set status=excluded.status, fail_count=excluded.fail_count,
       last_alert_at=excluded.last_alert_at, last_message=excluded.last_message, updated_at=excluded.updated_at`,
  )
    .bind(key, nextStatus, nextFails, nextAlertAt, message, nowS)
    .run();

  if (shouldAlert) {
    await logOpsError(env, "watchdog", "error", `${key} down: ${message}`, {
      failCount: nextFails,
    });
    await notifyOpsEmail(env, {
      key,
      status: "down",
      message,
      details: { failCount: nextFails },
    });
  }
  return { status: nextStatus, failCount: nextFails, message };
}

async function triggerWorkerTick(env) {
  const tickUrl = env.WORKER_TICK_URL || DEFAULT_WORKER_TICK_URL;
  const r = await fetch(tickUrl, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.GATEWAY_TOKEN}`,
      "content-type": "application/json",
    },
    body: "{}",
    signal: AbortSignal.timeout(55000),
  });
  const text = await r.text();
  if (!r.ok) {
    throw new Error(`worker tick HTTP ${r.status}: ${text.slice(0, 240)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    return { ok: true, raw: text.slice(0, 200) };
  }
}

async function runWatchdog(env) {
  const nowS = Math.floor(Date.now() / 1000);
  const ctrl = await env.DB.prepare(
    "select desired_state, state, last_heartbeat from supervisor_control where id = 'singleton'",
  ).first();

  let workerRes;
  if (!ctrl) {
    workerRes = await updateAlertState(env, "worker_heartbeat", true, "supervisor_control not initialized");
  } else if (ctrl.desired_state === "paused") {
    workerRes = await updateAlertState(env, "worker_heartbeat", true, "worker paused by admin");
  } else {
    const lastHb = Number(ctrl.last_heartbeat ?? 0);
    const age = nowS - lastHb;
    const ok = lastHb > 0 && age <= 660;
    workerRes = await updateAlertState(
      env,
      "worker_heartbeat",
      ok,
      ok ? `heartbeat fresh (${age}s ago)` : `stale heartbeat (${lastHb ? `${age}s` : "never"})`,
    );
  }

  let webOk = false;
  let webMsg = "";
  try {
    const r = await fetch("https://www.strattice.in/api/health", {
      signal: AbortSignal.timeout(5000),
    });
    webOk = r.ok;
    webMsg = `HTTP ${r.status}`;
  } catch (e) {
    webMsg = e instanceof Error ? e.message : "fetch failed";
  }
  const webRes = await updateAlertState(env, "web_health", webOk, webMsg);

  return { ok: workerRes.status === "ok" && webRes.status === "ok", worker: workerRes, web: webRes };
}

async function runBackup(env) {
  if (!env.BACKUPS) {
    throw new Error("BACKUPS R2 binding not configured");
  }
  const now = new Date();
  const nowS = Math.floor(now.getTime() / 1000);
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const key = `backups/d1-${stamp}.json`;

  const tables = {};
  const counts = {};
  for (const tbl of BACKUP_TABLES) {
    try {
      const res = await env.DB.prepare(`select * from "${tbl}"`).all();
      const rows = res.results ?? [];
      tables[tbl] = rows;
      counts[tbl] = rows.length;
    } catch {
      counts[tbl] = -1;
    }
  }

  const payload = JSON.stringify({
    version: 1,
    createdAt: now.toISOString(),
    database: "strattice",
    counts,
    tables,
  });

  await env.BACKUPS.put(key, payload, {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });
  const bytes = new TextEncoder().encode(payload).byteLength;

  // Prune R2 backups older than 30 days.
  const cutoffMs = now.getTime() - BACKUP_RETENTION_DAYS * 86400 * 1000;
  let cursor;
  do {
    const listed = await env.BACKUPS.list({ prefix: "backups/", cursor });
    const oldKeys = (listed.objects || [])
      .filter((o) => o.uploaded && o.uploaded.getTime() < cutoffMs)
      .map((o) => o.key);
    if (oldKeys.length) await env.BACKUPS.delete(oldKeys);
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  await env.DB.prepare(
    "insert into ops_backups(id, bucket, object_key, bytes, tables_json, status, error, created_at) values (?, ?, ?, ?, ?, 'ok', null, ?)",
  )
    .bind(crypto.randomUUID(), "strattice-backups", key, bytes, JSON.stringify(counts), nowS)
    .run();

  return { ok: true, key, bytes, counts };
}

const gateway = {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true });
    }
    if (request.method !== "POST") {
      return json({ success: false, error: "method not allowed" }, 405);
    }
    if (!(await authorized(request, env.GATEWAY_TOKEN))) {
      return json({ success: false, error: "unauthorized" }, 401);
    }

    try {
      if (url.pathname === "/ops/tick") {
        await readJsonBody(request, true);
        return json({ success: true, ...(await triggerWorkerTick(env)) });
      }
      if (url.pathname === "/ops/watchdog") {
        await readJsonBody(request, true);
        return json({ success: true, ...(await runWatchdog(env)) });
      }
      if (url.pathname === "/ops/backup") {
        await readJsonBody(request, true);
        return json({ success: true, ...(await runBackup(env)) });
      }

      const payload = await readJsonBody(request);
      if (url.pathname === "/query") {
        const res = await bindStmt(env.DB, payload).all();
        return json({
          success: true,
          results: res.results ?? [],
          meta: res.meta ?? null,
        });
      }
      if (url.pathname === "/batch") {
        const list = payload?.statements;
        if (!Array.isArray(list) || list.length === 0) {
          return json({ success: false, error: "statements array required" }, 400);
        }
        if (list.length > MAX_BATCH) {
          return json(
            { success: false, error: `too many statements (${list.length} > ${MAX_BATCH})` },
            400,
          );
        }
        const stmts = list.map((item) => bindStmt(env.DB, item));
        const res = await env.DB.batch(stmts);
        return json({
          success: true,
          results: res.map((r) => r.results ?? []),
        });
      }
      return json({ success: false, error: "not found" }, 404);
    } catch (err) {
      const status =
        typeof err?.status === "number" && err.status >= 400 && err.status < 500
          ? err.status
          : 500;
      const msg = err instanceof Error ? err.message : "query failed";
      return json({ success: false, error: msg }, status);
    }
  },

  async scheduled(controller, env, ctx) {
    if (controller.cron === "0 2 * * *") {
      ctx.waitUntil(
        runBackup(env).catch(async (e) => {
          const msg = e instanceof Error ? e.message : String(e);
          await logOpsError(env, "backup-cron", "error", msg);
          await notifyOpsEmail(env, {
            key: "d1_backup",
            status: "error",
            message: msg,
          });
        }),
      );
      return;
    }
    ctx.waitUntil(
      (async () => {
        try {
          await triggerWorkerTick(env);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          await logOpsError(env, "worker-tick-cron", "error", msg);
        }
        try {
          await runWatchdog(env);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          await logOpsError(env, "watchdog-cron", "error", msg);
          await notifyOpsEmail(env, {
            key: "watchdog_cron",
            status: "error",
            message: msg,
          });
        }
      })(),
    );
  },
};

export default gateway;
