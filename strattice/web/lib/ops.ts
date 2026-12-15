import { randomUUID } from "node:crypto";
import { d1Batch, d1Query } from "@/lib/d1";

export interface AdminAuditLogRow {
  id: string;
  admin_email: string;
  action: string;
  target_user_id: string | null;
  details_json: string | null;
  created_at: number;
}

export interface OpsErrorRow {
  id: string;
  source: string;
  level: string;
  message: string;
  meta_json: string | null;
  created_at: number;
}

export interface OpsBackupRow {
  id: string;
  bucket: string;
  object_key: string;
  bytes: number;
  tables_json: string;
  status: string;
  error: string | null;
  created_at: number;
}

export interface OpsAlertRow {
  key: string;
  status: string;
  fail_count: number;
  last_alert_at: number;
  last_message: string | null;
  updated_at: number;
}

export interface OpsOverview {
  errors: OpsErrorRow[];
  backups: OpsBackupRow[];
  alerts: OpsAlertRow[];
  fxUpdatedAt: number | null;
  candlePairs: number;
  candleUpdatedAt: number | null;
}

const OPS_ERRORS_DDL = `create table if not exists ops_errors (
  id         text primary key,
  source     text not null,
  level      text not null default 'error',
  message    text not null,
  meta_json  text,
  created_at integer not null
)`;

export async function reportOpsError(
  source: string,
  message: string,
  meta?: Record<string, unknown>,
  level: "error" | "warn" | "info" = "error",
): Promise<void> {
  const cleanMsg = String(message || "unknown error").slice(0, 400);
  const metaJson = meta ? JSON.stringify(meta).slice(0, 1000) : null;
  const nowS = Math.floor(Date.now() / 1000);
  const id = randomUUID();
  const sql =
    "insert into ops_errors(id, source, level, message, meta_json, created_at) values (?, ?, ?, ?, ?, ?)";
  const params = [id, source.slice(0, 40), level, cleanMsg, metaJson, nowS];

  try {
    await d1Query(sql, params);
  } catch (e) {
    if (String(e).includes("no such table: ops_errors")) {
      try {
        await d1Query(OPS_ERRORS_DDL);
        await d1Query(sql, params);
      } catch {
        // Never break callers if ops logging fails.
      }
    }
  }
}

export async function clearOpsErrors(): Promise<void> {
  try {
    await d1Query("delete from ops_errors");
  } catch (e) {
    if (!String(e).includes("no such table: ops_errors")) throw e;
  }
}

export async function dismissOpsError(id: string): Promise<void> {
  try {
    await d1Query("delete from ops_errors where id = ?", [id]);
  } catch (e) {
    if (!String(e).includes("no such table: ops_errors")) throw e;
  }
}

const ADMIN_AUDIT_DDL = `create table if not exists admin_audit_logs (
  id             text primary key,
  admin_email    text not null,
  action         text not null,
  target_user_id text,
  details_json   text,
  created_at     integer not null
)`;

export async function logAdminAudit(
  adminEmail: string,
  action: string,
  targetUserId?: string | null,
  details?: Record<string, unknown> | null,
): Promise<void> {
  const id = randomUUID();
  const nowS = Math.floor(Date.now() / 1000);
  const detailsJson = details ? JSON.stringify(details).slice(0, 1000) : null;
  const sql =
    "insert into admin_audit_logs(id, admin_email, action, target_user_id, details_json, created_at) values (?, ?, ?, ?, ?, ?)";
  const params = [
    id,
    adminEmail.slice(0, 120),
    action.slice(0, 80),
    targetUserId ? targetUserId.slice(0, 128) : null,
    detailsJson,
    nowS,
  ];
  try {
    await d1Query(sql, params);
  } catch (e) {
    if (String(e).includes("no such table: admin_audit_logs")) {
      try {
        await d1Query(ADMIN_AUDIT_DDL);
        await d1Query(sql, params);
      } catch {
        // Never break admin operations if audit logging fails.
      }
    }
  }
}

export async function listAdminAuditLogs(
  limit = 25,
): Promise<AdminAuditLogRow[]> {
  try {
    return await d1Query<AdminAuditLogRow>(
      "select id, admin_email, action, target_user_id, details_json, created_at from admin_audit_logs order by created_at desc limit ?",
      [Math.min(100, Math.max(1, limit))],
    );
  } catch {
    return [];
  }
}

export function isOpsHealthy(
  overview: OpsOverview,
  supervisor: {
    desired_state: string;
    last_heartbeat: number | null;
    last_error: string | null;
  },
  serverNowMs: number,
): boolean {
  const nowSec = Math.floor(serverNowMs / 1000);
  if (overview.alerts.some((a) => a.status !== "ok")) return false;
  const latestBackup = overview.backups[0];
  if (latestBackup && latestBackup.status !== "ok") return false;
  const paused = supervisor.desired_state === "paused";
  if (!paused) {
    if (
      supervisor.last_heartbeat == null ||
      nowSec - supervisor.last_heartbeat > 240
    ) {
      return false;
    }
    if (supervisor.last_error) return false;
  }
  const hasRecentError = overview.errors.some(
    (e) => e.level === "error" && nowSec - e.created_at < 86_400,
  );
  if (hasRecentError) return false;
  return true;
}

export async function getOpsOverview(): Promise<OpsOverview> {
  try {
    const [errors, backups, alerts, fxRows, candleStats] = await d1Batch<unknown>([
      {
        sql: "select id, source, level, message, meta_json, created_at from ops_errors order by created_at desc limit 30",
      },
      {
        sql: "select id, bucket, object_key, bytes, tables_json, status, error, created_at from ops_backups order by created_at desc limit 10",
      },
      {
        sql: "select key, status, fail_count, last_alert_at, last_message, updated_at from ops_alerts order by updated_at desc",
      },
      {
        sql: "select updated_at from fx_rates where base = 'USD'",
      },
      {
        sql: "select count(*) as n, max(updated_at) as latest from market_candles",
      },
    ]);

    const fxRow = (fxRows as Array<{ updated_at: number }>)[0];
    const cs = (candleStats as Array<{ n: number; latest: number | null }>)[0];
    return {
      errors: errors as OpsErrorRow[],
      backups: backups as OpsBackupRow[],
      alerts: alerts as OpsAlertRow[],
      fxUpdatedAt: fxRow ? Number(fxRow.updated_at) : null,
      candlePairs: cs ? Number(cs.n) : 0,
      candleUpdatedAt: cs?.latest != null ? Number(cs.latest) : null,
    };
  } catch {
    return {
      errors: [],
      backups: [],
      alerts: [],
      fxUpdatedAt: null,
      candlePairs: 0,
      candleUpdatedAt: null,
    };
  }
}
