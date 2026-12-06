// Server-only admin gate. Never imported into client components so the owner's email
// is never bundled into public client JavaScript.
import "server-only";

export const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || "")
  .trim()
  .toLowerCase();

if (
  !ADMIN_EMAIL &&
  process.env.NODE_ENV === "production" &&
  process.env.NEXT_PHASE !== "phase-production-build"
) {
  console.warn(
    "[config] missing ADMIN_EMAIL in production - owner console is locked",
  );
}

export function isAdmin(email?: string | null): boolean {
  return (
    !!ADMIN_EMAIL &&
    !!email &&
    email.trim().toLowerCase() === ADMIN_EMAIL
  );
}
