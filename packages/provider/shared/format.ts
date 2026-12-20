/**
 * Decode speed display: dsh Web's precision (whole numbers at 10 or above, one decimal below),
 * with thousands grouped by commas.
 */
export function formatTokensPerSecond(value: number): string {
  const clamped = Math.max(0, value);
  if (clamped < 10) return String(Math.round(clamped * 10) / 10);
  return String(Math.round(clamped)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
