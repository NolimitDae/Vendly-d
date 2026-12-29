/**
 * Where to go after logging in or signing up: `?redirect=/some/page` on the login, register and code
 * pages, so someone who had to stop to log in comes back to what they were doing.
 */

/** `to` when it is a page on this site, else null (never another website, never the login pages themselves). */
export function safePath(to: string | null | undefined): string | null {
  // browsers read "//x" and "/\x" as another site, and drop tabs and newlines inside a URL
  if (!to || !to.startsWith("/") || /^\/[/\\]/.test(to) || /[\u0000-\u001f\\]/.test(to)) return null;
  if (/^\/(login|register|otp|forget-password|change-password|confirmationPass)(?=[/?#]|$)/.test(to)) return null;
  return to;
}

/** The page this visit should return to, from the current address. */
export function returnTo(): string | null {
  if (typeof window === "undefined") return null;
  return safePath(new URLSearchParams(window.location.search).get("redirect"));
}

/** `path` carrying the page to return to (unchanged when there is none). */
export function withReturn(path: string, to: string | null): string {
  if (!to) return path;
  return `${path}${path.includes("?") ? "&" : "?"}redirect=${encodeURIComponent(to)}`;
}

/** Customer sign-up for someone who wants to book, then back to `to`. */
export const signUpToBook = (to: string) => withReturn("/register?type=CLIENT", to);
