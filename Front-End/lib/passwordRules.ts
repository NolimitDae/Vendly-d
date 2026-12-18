/** The same password rules as the app: 8+ characters with a symbol, different from the old one, typed twice. */
export function passwordProblems(current: string, next: string, confirm: string) {
  return {
    longEnough: next.length >= 8,
    hasSymbol: /[^A-Za-z0-9]/.test(next),
    different: !!next && next !== current,
    matches: !!next && next === confirm,
  };
}

export const passwordReady = (current: string, next: string, confirm: string) =>
  !!current && Object.values(passwordProblems(current, next, confirm)).every(Boolean);

export const looksLikeEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());
