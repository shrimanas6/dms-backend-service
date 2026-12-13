/**
 * Rate_Limiter.
 *
 * An in-process, per-Recipient_Id sliding-window counter. Per recipient it
 * keeps the timestamps of requests received within the last 60 seconds. When a
 * new request would make the count exceed 5 within the rolling window, the
 * request is rejected. Window entries older than 60 seconds are pruned on each
 * check.
 *
 * Rationale (see design.md, Rate_Limiter): an in-memory limiter is sufficient
 * for the current single-process deployment. The interface is intentionally
 * narrow (`allow(recipientId, now)`) so a shared store (e.g. a Supabase table
 * or Redis) can replace it later without touching callers.
 */

/** Rolling window size, in milliseconds. */
export const WINDOW_MS = 60_000;

/** Maximum number of requests permitted per rolling window, per recipient. */
export const LIMIT = 5;

/**
 * Create an in-process sliding-window rate limiter.
 *
 * @param {{ windowMs?: number, limit?: number }} [options]
 * @returns {{ allow(recipientId: string, now: number): boolean }}
 */
export function createRateLimiter({ windowMs = WINDOW_MS, limit = LIMIT } = {}) {
  /** @type {Map<string, number[]>} recipientId -> ascending request timestamps */
  const buckets = new Map();

  return {
    /**
     * Record a request and report whether it is within quota.
     *
     * Prunes entries older than `windowMs` on each check, then admits the
     * request only if doing so keeps the count within `limit` for the rolling
     * window. Returns `true` when within quota, `false` otherwise.
     *
     * @param {string} recipientId
     * @param {number} now - current time in ms (e.g. `Date.now()`)
     * @returns {boolean}
     */
    allow(recipientId, now) {
      const cutoff = now - windowMs;
      const existing = buckets.get(recipientId) || [];

      // Prune entries that have aged out of the rolling window.
      const recent = existing.filter((ts) => ts > cutoff);

      if (recent.length >= limit) {
        // At or over quota: reject without recording this request.
        buckets.set(recipientId, recent);
        return false;
      }

      recent.push(now);
      buckets.set(recipientId, recent);
      return true;
    },
  };
}

/**
 * Create an Express middleware that enforces the Rate_Limiter for the
 * authenticated caller.
 *
 * On rejection it responds `429 { "error": { "code": "rate_limited" } }` and
 * does NOT call `next()`, so no provider or gateway is ever contacted for the
 * excess request.
 *
 * `getKey` exists because the two auth middlewares in this codebase attach the
 * caller differently: the notification Auth_Middleware sets `req.recipientId`,
 * while the payment `requireAuth` sets `req.user`. Both must be mountable on the
 * same limiter middleware, and the key must never come from the request body -
 * a body-supplied key would let a caller reset their own quota at will.
 *
 * @param {object} [options]
 * @param {ReturnType<typeof createRateLimiter>} [options.limiter]
 * @param {(req: any) => string | undefined} [options.getKey]
 *   Extracts the quota key from the request. Defaults to `req.recipientId`.
 * @returns {(req: any, res: any, next: () => void) => void}
 */
export function createRateLimitMiddleware({
  limiter = createRateLimiter(),
  getKey = (req) => req.recipientId,
} = {}) {
  return function rateLimitMiddleware(req, res, next) {
    const key = getKey(req);

    // No key means the route was mounted without an auth middleware in front of
    // it. Fail closed rather than sharing one global bucket between all callers.
    if (!key) {
      res.status(401).json({ error: { code: 'unauthenticated' } });
      return;
    }

    if (limiter.allow(key, Date.now())) {
      next();
      return;
    }

    res.status(429).json({ error: { code: 'rate_limited' } });
  };
}
