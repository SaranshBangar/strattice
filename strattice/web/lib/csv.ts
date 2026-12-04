/** Safely format a single CSV cell while neutralizing spreadsheet formula injection
 *  (=, +, -, @, tab, CR starters — including after leading spaces). Plain signed
 *  numbers (like negative P&L) are preserved unquoted. */
export function csvCell(v: unknown): string {
  let s = String(v ?? "");
  const trimmed = s.replace(/^ +/, "");
  if (
    (/^[=+\-@\t\r]/.test(s) || /^[=+\-@]/.test(trimmed)) &&
    !/^-?\d+(\.\d+)?$/.test(trimmed)
  ) {
    s = `'${s}`;
  }
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
