export const LIMITS = {
  claimLimit: 1,
  leaseSeconds: 120,
  heartbeatSeconds: 30,
  maxTotalRuntimeSeconds: 15 * 60,
  hmacWindowSeconds: 300,
  maxBodyBytes: 256 * 1024,
  maxInlineResultBytes: 64 * 1024,
  reclaimBatch: 100,
  maxAttempts: 3,
  retryBaseSeconds: 10,
  retryMaxSeconds: 15 * 60,
  nonceRetentionSeconds: 10 * 60,
} as const;
