/** "Sat, Mar 14, 2027": event dates are calendar days, so read them in UTC. */
export function eventDay(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

/** Tomorrow as yyyy-mm-dd, the earliest date the form offers. */
export function tomorrowInput(now = new Date()) {
  const d = new Date(now.getTime() + 24 * 3600 * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
