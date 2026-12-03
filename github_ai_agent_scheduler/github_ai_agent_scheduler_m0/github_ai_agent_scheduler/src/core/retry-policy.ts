export function retryDelaySeconds(
  failureCount: number,
  base = 10,
  max = 15 * 60,
  random = Math.random(),
): number {
  const exponential = Math.min(base * 2 ** Math.max(0, failureCount - 1), max);
  return Math.floor(exponential * (0.5 + random()));
}
