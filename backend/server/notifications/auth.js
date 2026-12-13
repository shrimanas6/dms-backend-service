// Auth_Middleware (Notification_Service)
//
// Validates a Supabase JWT on the notification endpoint and resolves the
// authenticated Recipient_Id.
//
// Reuses the existing `requireAuth` pattern from backend/server/index.js:
// verification goes through `supabaseAdmin.auth.getUser(token)`, which validates
// the signature and expiry and detects revoked sessions, so no local JWT library
// is required. Supabase's verification already enforces the `exp` claim; a
// clock-skew tolerance of at most 60 seconds applies to that check.
//
// On success the middleware attaches `req.recipientId` (the resolved user id /
// JWT `sub` claim) and calls `next()`. A missing `Authorization: Bearer` header,
// a verification failure (error or no user), or an unresolved `sub` all yield
// `401 { "error": { "code": "unauthenticated" } }` with no downstream provider
// call (next() is not invoked).
//
// Requirements: 9.1, 9.2, 9.3

/** The single error body returned for every authentication failure. */
const UNAUTHENTICATED_BODY = { error: { code: 'unauthenticated' } };

/**
 * Create the Auth_Middleware.
 *
 * @param {{ auth: { getUser: (token: string) => Promise<{ data?: { user?: { id?: string } }, error?: unknown }> } }} supabaseAdmin
 *   Supabase service-role client. Injected so it can be mocked in tests.
 * @returns {(req: import('express').Request, res: import('express').Response, next: import('express').NextFunction) => Promise<void>}
 */
export function createAuthMiddleware(supabaseAdmin) {
  return async function authMiddleware(req, res, next) {
    // Extract the bearer token from the Authorization header.
    const header = req.headers?.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;

    // Requirement 9.2: a missing header yields 401 with no provider call.
    if (!token) {
      res.status(401).json(UNAUTHENTICATED_BODY);
      return;
    }

    let data;
    let error;
    try {
      // Supabase verifies signature + expiry (with its own skew tolerance) and
      // detects revoked sessions.
      ({ data, error } = await supabaseAdmin.auth.getUser(token));
    } catch (err) {
      // Requirement 9.2: verification failure yields 401 with no provider call.
      res.status(401).json(UNAUTHENTICATED_BODY);
      return;
    }

    // Requirement 9.2: verification failure (error or no user) yields 401.
    if (error || !data?.user) {
      res.status(401).json(UNAUTHENTICATED_BODY);
      return;
    }

    // Requirement 9.3: the resolved `sub` (user id) must be present/non-empty.
    const recipientId =
      typeof data.user.id === 'string' ? data.user.id.trim() : '';
    if (!recipientId) {
      res.status(401).json(UNAUTHENTICATED_BODY);
      return;
    }

    // Requirement 9.1: success -> attach Recipient_Id and allow the request.
    req.recipientId = recipientId;
    next();
  };
}

export default createAuthMiddleware;
