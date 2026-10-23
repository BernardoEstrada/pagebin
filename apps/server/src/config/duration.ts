const UNITS: Record<string, number> = {
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** Parses "90s", "15m", "6h", "30d" (or a bare number of seconds) into milliseconds. */
export function parseDuration(input: string): number {
  const match = /^(\d+)\s*([smhd]?)$/.exec(input.trim());
  if (!match) throw new Error(`Invalid duration "${input}". Use e.g. 15m, 6h or 30d.`);
  const value = Number(match[1]);
  return value * (UNITS[match[2] || 's'] ?? 1000);
}
