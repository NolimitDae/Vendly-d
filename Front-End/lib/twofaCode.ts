/**
 * Sign-in codes for two-step login: either the 6 digits from the authenticator app, or a one-time
 * backup code like "k7m2q-x9p4t" (for a lost or new phone).
 */

/** Keeps what was typed or pasted to letters, digits and "-" (spaces dropped), at most 11 characters. */
export const cleanCode = (v: string, backup = true) =>
  backup ? v.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 11) : v.replace(/\D/g, "").slice(0, 6);

/** Whether the code is complete: 6 digits, or a 10-character backup code (the "-" is optional). */
export const codeReady = (v: string) => /^\d{6}$/.test(v) || /^[a-z0-9]{10}$/.test(v.replace(/-/g, ""));
