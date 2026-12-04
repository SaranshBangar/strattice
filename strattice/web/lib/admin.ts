// Server-only admin gate. Never imported into client components so the owner's email
// is never bundled into public client JavaScript.
import "server-only";

export const ADMIN_EMAIL = (
  process.env.ADMIN_EMAIL ||
  process.env.NEXT_PUBLIC_ADMIN_EMAIL ||
  "saranshbangad@gmail.com"
).toLowerCase();

export function isAdmin(email?: string | null): boolean {
  return !!email && email.toLowerCase() === ADMIN_EMAIL;
}
