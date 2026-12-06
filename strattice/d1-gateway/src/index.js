const MAX_BODY_BYTES = 512 * 1024;
const MAX_PARAMS = 100;
const MAX_BATCH = 50;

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

async function readJsonBody(request) {
  const cl = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(cl) && cl > MAX_BODY_BYTES) {
    throw Object.assign(new Error("request body too large"), { status: 413 });
  }
  const buf = await request.arrayBuffer();
  if (buf.byteLength > MAX_BODY_BYTES) {
    throw Object.assign(new Error("request body too large"), { status: 413 });
  }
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
};

export default gateway;
