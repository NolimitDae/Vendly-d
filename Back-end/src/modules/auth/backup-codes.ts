import { createHash, randomInt } from 'crypto';

/**
 * One-time backup codes for two-step login, for when the authenticator app isn't to hand (a lost or new
 * phone). Shown once when two-step login is turned on (or new ones are made); only their hashes are kept,
 * and each works once. They look like "k7m2q-x9p4t": ten letters and digits, without look-alikes (0/o, 1/l/i).
 */

export const BACKUP_CODE_COUNT = 10;
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/** "K7M2Q X9P4T" / "k7m2q-x9p4t" -> "k7m2qx9p4t" */
export const normalizeBackupCode = (code: string) => (code ?? '').toLowerCase().replace(/[\s-]/g, '');

/** Whether what was typed is shaped like a backup code (an authenticator code is 6 digits). */
export const looksLikeBackupCode = (code: string) => /^[a-z0-9]{10}$/.test(normalizeBackupCode(code)) && !/^\d{6}$/.test(code.trim());

export const hashBackupCode = (code: string) => createHash('sha256').update(normalizeBackupCode(code)).digest('hex');

/** New codes to show the person once, and the hashes to keep. */
export function makeBackupCodes(count = BACKUP_CODE_COUNT) {
  const codes: string[] = [];
  while (codes.length < count) {
    let raw = '';
    for (let i = 0; i < 10; i++) raw += ALPHABET[randomInt(ALPHABET.length)];
    const code = `${raw.slice(0, 5)}-${raw.slice(5)}`;
    if (!codes.includes(code)) codes.push(code);
  }
  return { codes, hashes: codes.map(hashBackupCode) };
}
