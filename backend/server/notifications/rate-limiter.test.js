// Feature: notification-system - Rate_Limiter (Requirement 9.4)

import { describe, it, expect, vi } from 'vitest';
import { createRateLimiter, createRateLimitMiddleware, LIMIT, WINDOW_MS } from './rate-limiter.js';

/** Minimal Express response double that records status + body. */
function fakeRes() {
  const res = {
    statusCode: null,
    body: null,
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(payload) {
      res.body = payload;
      return res;
    },
  };
  return res;
}

describe('createRateLimiter', () => {
  it('admits exactly LIMIT requests in a window and rejects the next', () => {
    const limiter = createRateLimiter();
    const t0 = 1_000_000;

    for (let i = 0; i < LIMIT; i++) {
      expect(limiter.allow('user-1', t0 + i)).toBe(true);
    }
    expect(limiter.allow('user-1', t0 + LIMIT)).toBe(false);
  });

  it('keeps buckets separate per recipient', () => {
    const limiter = createRateLimiter();
    const t0 = 1_000_000;

    for (let i = 0; i < LIMIT; i++) limiter.allow('user-1', t0 + i);

    expect(limiter.allow('user-1', t0 + LIMIT)).toBe(false);
    expect(limiter.allow('user-2', t0 + LIMIT)).toBe(true);
  });

  it('frees capacity once entries age out of the window', () => {
    const limiter = createRateLimiter();
    const t0 = 1_000_000;

    for (let i = 0; i < LIMIT; i++) limiter.allow('user-1', t0);
    expect(limiter.allow('user-1', t0)).toBe(false);

    // Still inside the window one millisecond before it closes...
    expect(limiter.allow('user-1', t0 + WINDOW_MS - 1)).toBe(false);
    // ...and free at exactly WINDOW_MS, since pruning keeps `ts > now - window`
    // and an entry exactly one window old is no longer inside it.
    expect(limiter.allow('user-1', t0 + WINDOW_MS)).toBe(true);
  });

  it('does not record a rejected request, so hammering cannot extend the ban', () => {
    const limiter = createRateLimiter({ limit: 2, windowMs: 1000 });

    expect(limiter.allow('u', 0)).toBe(true);
    expect(limiter.allow('u', 1)).toBe(true);
    // Ten rejected attempts at t=2 must not push the window forward.
    for (let i = 0; i < 10; i++) expect(limiter.allow('u', 2)).toBe(false);
    // The two admitted entries age out at t=1001/1002.
    expect(limiter.allow('u', 1002)).toBe(true);
  });

  it('honours injected limit and window options', () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 10 });
    expect(limiter.allow('u', 0)).toBe(true);
    expect(limiter.allow('u', 5)).toBe(false);
    expect(limiter.allow('u', 11)).toBe(true);
  });
});

describe('createRateLimitMiddleware', () => {
  it('calls next() while within quota', () => {
    const middleware = createRateLimitMiddleware();
    const next = vi.fn();
    const res = fakeRes();

    middleware({ recipientId: 'user-1' }, res, next);

    expect(next).toHaveBeenCalledOnce();
    expect(res.statusCode).toBeNull();
  });

  it('responds 429 rate_limited and does NOT call next() past quota', () => {
    const middleware = createRateLimitMiddleware({
      limiter: createRateLimiter({ limit: 1, windowMs: 60_000 }),
    });
    const next = vi.fn();

    middleware({ recipientId: 'user-1' }, fakeRes(), next);
    const res = fakeRes();
    middleware({ recipientId: 'user-1' }, res, next);

    expect(next).toHaveBeenCalledOnce(); // only the first request got through
    expect(res.statusCode).toBe(429);
    expect(res.body).toEqual({ error: { code: 'rate_limited' } });
  });

  it('fails closed with 401 when no key is present on the request', () => {
    // Guards against mounting the limiter without an auth middleware in front,
    // which would otherwise put every caller in one shared bucket.
    const middleware = createRateLimitMiddleware();
    const next = vi.fn();
    const res = fakeRes();

    middleware({}, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it('supports a custom key extractor for the payment routes', () => {
    const middleware = createRateLimitMiddleware({
      limiter: createRateLimiter({ limit: 1, windowMs: 60_000 }),
      getKey: (req) => req.user?.id,
    });
    const next = vi.fn();

    middleware({ user: { id: 'payer-1' } }, fakeRes(), next);
    const res = fakeRes();
    middleware({ user: { id: 'payer-1' } }, res, next);

    expect(next).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(429);

    // A different payer still has their own quota.
    const otherRes = fakeRes();
    const otherNext = vi.fn();
    middleware({ user: { id: 'payer-2' } }, otherRes, otherNext);
    expect(otherNext).toHaveBeenCalledOnce();
  });
});
