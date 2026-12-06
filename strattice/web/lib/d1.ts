// Cloudflare D1 access via native Workers D1 Gateway (preferred, zero CF REST API
// 1,200/5min cap + native batching), Cloudflare D1 REST API fallback, or local
// node:sqlite for dev/load-testing. Use `?` positional params (SQLite style).
const gatewayUrl = () => (process.env.D1_GATEWAY_URL || "").replace(/\/+$/, "");
const gatewayToken = () => process.env.D1_GATEWAY_TOKEN || "";
const cfAccount = () => process.env.CF_ACCOUNT_ID || "";
const cfDb = () => process.env.CF_D1_DATABASE_ID || "";
const cfToken = () => process.env.CF_API_TOKEN || "";

function useLocalMode(): boolean {
  const hasGw = !!gatewayUrl() && !!gatewayToken();
  const hasCf = !!cfAccount() && !!cfDb() && !!cfToken();
  return !hasGw && !hasCf && (Boolean(process.env.D1_LOCAL_PATH) || process.env.NODE_ENV !== "production");
}

type SqliteDb = {
  exec(sql: string): void;
  prepare(sql: string): { all(...params: unknown[]): unknown[] };
  close?(): void;
};

let localDb: SqliteDb | null = null;
let localDbPath: string | null = null;

function getLocalDb(): SqliteDb {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { DatabaseSync } = require("node:sqlite");
  const fs = require("node:fs");
  const path = require("node:path");
  /* eslint-enable @typescript-eslint/no-require-imports */
  const file =
    process.env.D1_LOCAL_PATH ?? path.join(process.cwd(), ".data", "dev.db");
  if (localDb && localDbPath === file) return localDb;
  if (localDb && typeof localDb.close === "function") {
    try {
      localDb.close();
    } catch {}
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file) as SqliteDb;
  db.exec("pragma journal_mode = wal");
  db.exec("pragma busy_timeout = 10000");
  db.exec("pragma foreign_keys = on");
  // schema.sql is `create table if not exists` throughout, so re-applying is a no-op.
  const schema = path.join(process.cwd(), "..", "db", "schema.sql");
  if (fs.existsSync(schema)) db.exec(fs.readFileSync(schema, "utf8"));
  localDb = db;
  localDbPath = file;
  return db;
}

// D1's REST API accepts booleans/undefined in params; node:sqlite does not.
function bindable(v: unknown): unknown {
  if (v === undefined) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  return v;
}

function restEndpoint(): string {
  const acct = cfAccount();
  const db = cfDb();
  const tok = cfToken();
  if (!acct || !db || !tok)
    throw new Error("set D1_GATEWAY_URL/D1_GATEWAY_TOKEN or CF_ACCOUNT_ID, CF_D1_DATABASE_ID, CF_API_TOKEN");
  return `https://api.cloudflare.com/client/v4/accounts/${acct}/d1/database/${db}/query`;
}

async function postWithRetry(
  url: string,
  token: string,
  payload: unknown,
  isRead: boolean,
): Promise<Response> {
  const delaysMs = isRead ? [150, 400] : [];
  let r: Response | null = null;
  for (let attempt = 0; attempt <= delaysMs.length; attempt++) {
    try {
      r = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      if (
        !r.ok &&
        isRead &&
        attempt < delaysMs.length &&
        (r.status === 429 || (r.status >= 502 && r.status <= 504))
      ) {
        await new Promise((res) => setTimeout(res, delaysMs[attempt]));
        continue;
      }
      break;
    } catch (e) {
      if (isRead && attempt < delaysMs.length) {
        await new Promise((res) => setTimeout(res, delaysMs[attempt]));
        continue;
      }
      throw e;
    }
  }
  if (!r) throw new Error("D1 request failed without response");
  return r;
}

export async function d1Query<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  if (useLocalMode()) {
    const db = getLocalDb();
    return db.prepare(sql).all(...params.map(bindable)) as T[];
  }
  const isRead = /^\s*(select|with)\b/i.test(sql);
  const gwUrl = gatewayUrl();
  const gwTok = gatewayToken();
  if (gwUrl && gwTok) {
    const r = await postWithRetry(`${gwUrl}/query`, gwTok, { sql, params }, isRead);
    if (!r.ok) {
      const errText = await r.text().catch(() => "");
      throw new Error(`D1 Gateway HTTP ${r.status}: ${errText.slice(0, 200)}`);
    }
    const body = await r.json();
    if (!body?.success) {
      throw new Error("D1 Gateway error: " + JSON.stringify(body?.error ?? body));
    }
    return (body.results ?? []) as T[];
  }

  const r = await postWithRetry(restEndpoint(), cfToken(), { sql, params }, isRead);
  if (!r.ok) {
    const errText = await r.text().catch(() => "");
    throw new Error(`D1 HTTP ${r.status}: ${errText.slice(0, 200)}`);
  }
  const body = await r.json();
  const firstResult = Array.isArray(body?.result) ? body.result[0] : undefined;
  if (!body?.success || !firstResult || firstResult.success === false) {
    throw new Error("D1 error: " + JSON.stringify(body?.errors ?? body));
  }
  return (firstResult.results ?? []) as T[];
}

export interface BatchStatement {
  sql: string;
  params?: unknown[];
}

/** Execute multiple SQL statements in one D1 Worker batch HTTP hop when available. */
export async function d1Batch<T = Record<string, unknown>>(
  statements: BatchStatement[],
): Promise<T[][]> {
  if (statements.length === 0) return [];
  if (useLocalMode()) {
    const db = getLocalDb();
    return statements.map(
      (s) => db.prepare(s.sql).all(...(s.params ?? []).map(bindable)) as T[],
    );
  }
  const gwUrl = gatewayUrl();
  const gwTok = gatewayToken();
  const allReads = statements.every((s) => /^\s*(select|with)\b/i.test(s.sql));
  if (gwUrl && gwTok) {
    const out: T[][] = [];
    for (let i = 0; i < statements.length; i += 40) {
      const chunk = statements.slice(i, i + 40);
      const r = await postWithRetry(
        `${gwUrl}/batch`,
        gwTok,
        { statements: chunk },
        allReads,
      );
      if (!r.ok) {
        const errText = await r.text().catch(() => "");
        throw new Error(`D1 Gateway batch HTTP ${r.status}: ${errText.slice(0, 200)}`);
      }
      const body = await r.json();
      if (!body?.success || !Array.isArray(body.results)) {
        throw new Error("D1 Gateway batch error: " + JSON.stringify(body?.error ?? body));
      }
      out.push(...(body.results as T[][]));
    }
    return out;
  }
  return Promise.all(statements.map((s) => d1Query<T>(s.sql, s.params ?? [])));
}

export async function d1First<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T | null> {
  const rows = await d1Query<T>(sql, params);
  return rows[0] ?? null;
}
