// Admin dashboard API.
//
//   GET  /api/admin/me                       200 when the caller is an admin, else 403
//   GET  /api/admin/summary                  totals for the summary cards
//   GET  /api/admin/donations                ?status=pending|paid|rejected|all &q &from &to &page
//   GET  /api/admin/donations/export         same filters, as a CSV download
//   POST /api/admin/donations/:id/verify     pending|rejected -> paid
//   POST /api/admin/donations/:id/reject     pending|paid -> rejected   { reason }
//   POST /api/admin/settings                 { temple_name_en, temple_name_kn } -> { settings }
//
// Who is an admin is decided by the admin_users table, checked on EVERY request.
// The frontend reads the same table to decide whether to show the Admin link, but
// that check is cosmetic; this one is the gate.

import { createRateLimiter, createRateLimitMiddleware } from '../notifications/rate-limiter.js';
import { buildReviewEmail, receiptFilename, toCsv } from '../payments/donations.js';
import { buildReceiptPdf } from '../payments/receipt-pdf.js';

const ERROR_STATUS = {
    not_found: 404,
    invalid_action: 400,
    invalid_status: 400,
    invalid_date: 400,
    reason_required: 400,
    reason_too_long: 400,
    not_reviewable: 409,
    invalid_state: 409,
    utr_in_use: 409,
    invalid_temple_name: 400,
};

/** Express gives an array for a repeated query parameter; treat that as absent. */
function queryString(value) {
    return typeof value === 'string' ? value : '';
}

function sendError(res, result) {
    const { ok, code, ...details } = result;
    return res.status(ERROR_STATUS[code] ?? 400).json({ error: { code, ...details } });
}

/**
 * Middleware: lets the request through only when req.user (set by requireAuth)
 * has a row in admin_users.
 *
 * @param {{ supabaseAdmin: import('@supabase/supabase-js').SupabaseClient }} deps
 */
export function createRequireAdmin({ supabaseAdmin }) {
    return async function requireAdmin(req, res, next) {
        if (!req.user?.id) return res.status(401).json({ error: { code: 'unauthenticated' } });

        try {
            const { data, error } = await supabaseAdmin
                .from('admin_users')
                .select('user_id')
                .eq('user_id', req.user.id)
                .maybeSingle();

            if (error) throw error;
            if (!data) return res.status(403).json({ error: { code: 'forbidden' } });

            next();
        } catch (err) {
            console.error('Admin check failed:', err?.code || err?.message || 'unknown');
            return res.status(503).json({ error: { code: 'internal_error' } });
        }
    };
}

/**
 * @param {import('express').Express} app
 * @param {object} deps
 * @param {import('express').RequestHandler} deps.requireAuth
 * @param {import('express').RequestHandler} deps.requireAdmin
 * @param {ReturnType<import('../payments/donations.js').createDonationService>} deps.donations
 * @param {ReturnType<import('./site-settings.js').createSiteSettingsService>} deps.siteSettings
 * @param {(msg: { to: string, subject: string, text: string, html?: string }) => Promise<unknown>} deps.sendDonorEmail
 * @param {string} deps.frontendUrl
 * @param {() => number} [deps.now]
 */
export function registerAdminRoutes(app, {
    requireAuth,
    requireAdmin,
    donations,
    siteSettings,
    sendDonorEmail,
    frontendUrl,
    now = () => Date.now(),
}) {
    // Generous: an admin clearing the queue clicks a lot. The limit is per admin.
    const adminRateLimit = createRateLimitMiddleware({
        limiter: createRateLimiter({ limit: 120, windowMs: 60_000 }),
        getKey: (req) => req.user?.id,
    });

    const guard = [requireAuth, adminRateLimit, requireAdmin];

    app.get('/api/admin/me', ...guard, (req, res) => {
        res.json({ is_admin: true });
    });

    app.get('/api/admin/summary', ...guard, async (req, res) => {
        try {
            res.json(await donations.summary());
        } catch (err) {
            console.error('Admin summary failed:', err?.code || err?.message || 'unknown');
            res.status(500).json({ error: { code: 'internal_error' } });
        }
    });

    app.get('/api/admin/donations', ...guard, async (req, res) => {
        try {
            const result = await donations.list({
                status: queryString(req.query.status) || 'pending',
                q: queryString(req.query.q),
                from: queryString(req.query.from),
                to: queryString(req.query.to),
                page: queryString(req.query.page),
            });
            if (!result.ok) return sendError(res, result);

            const { ok, ...body } = result;
            res.json(body);
        } catch (err) {
            console.error('Admin donation list failed:', err?.code || err?.message || 'unknown');
            res.status(500).json({ error: { code: 'internal_error' } });
        }
    });

    app.get('/api/admin/donations/export', ...guard, async (req, res) => {
        try {
            const result = await donations.exportRows({
                status: queryString(req.query.status) || 'all',
                q: queryString(req.query.q),
                from: queryString(req.query.from),
                to: queryString(req.query.to),
            });
            if (!result.ok) return sendError(res, result);

            const day = new Date(now() + 330 * 60_000).toISOString().slice(0, 10);
            res.setHeader('Content-Type', 'text/csv; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="donations-${day}.csv"`);
            // Lets the dashboard warn that the file stopped at the row cap.
            res.setHeader('X-Export-Truncated', result.truncated ? 'true' : 'false');
            res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Export-Truncated');
            res.send(toCsv(result.items));
        } catch (err) {
            console.error('Admin export failed:', err?.code || err?.message || 'unknown');
            res.status(500).json({ error: { code: 'internal_error' } });
        }
    });

    /** @param {'verify' | 'reject'} action */
    function reviewHandler(action) {
        return async function handleReview(req, res) {
            try {
                const result = await donations.review({
                    donationId: req.params.id,
                    adminId: req.user.id,
                    action,
                    reason: req.body?.reason,
                });
                if (!result.ok) return sendError(res, result);

                const donation = result.donation;

                if (!result.unchanged) {
                    console.log(`[admin] ${req.user.id} ${action === 'verify' ? 'verified' : 'rejected'} donation ${donation.id}`);
                    notifyDevotee(action, donation);
                }

                res.json({ donation, unchanged: result.unchanged });
            } catch (err) {
                console.error(`Admin ${action} failed:`, err?.code || err?.message || 'unknown');
                res.status(500).json({ error: { code: 'internal_error' } });
            }
        };
    }

    /** Fire-and-forget: a failed email must not fail the admin's action. */
    function notifyDevotee(action, donation) {
        (async () => {
            const devotee = await donations.loadDevotee(donation.user_id);
            if (!devotee?.email) return;

            // The receipt PDF rides in the same email, so it costs no extra
            // send. If it cannot be built, the email still goes out without it.
            let attachments;
            if (action === 'verify' && donation.receipt_number) {
                try {
                    const content = await buildReceiptPdf({
                        name: devotee.name,
                        email: devotee.email,
                        amountPaise: donation.amount_paise,
                        utr: donation.utr_number,
                        receiptNumber: donation.receipt_number,
                        paidAt: donation.paid_at,
                        submittedAt: donation.created_at,
                    });
                    attachments = [{ filename: receiptFilename(donation.receipt_number), content }];
                } catch (err) {
                    console.error(`[admin] receipt PDF for donation ${donation.id} failed:`, err?.message ?? 'unknown');
                }
            }

            const message = buildReviewEmail({
                action,
                name: devotee.name,
                amountPaise: donation.amount_paise,
                utr: donation.utr_number,
                reason: donation.rejection_reason,
                frontendUrl,
                receiptNumber: donation.receipt_number,
                paidAt: donation.paid_at,
                submittedAt: donation.created_at,
                pdfAttached: Boolean(attachments),
            });
            const outcome = await sendDonorEmail({ to: devotee.email, ...message, ...(attachments ? { attachments } : {}) });
            if (outcome?.result && outcome.result !== 'sent') {
                console.warn(`[admin] review email for donation ${donation.id} not sent: ${outcome.reason ?? outcome.result}`);
            }
        })().catch((err) => {
            console.error('[admin] review email failed:', err?.message ?? 'unknown');
        });
    }

    app.post('/api/admin/donations/:id/verify', ...guard, reviewHandler('verify'));
    app.post('/api/admin/donations/:id/reject', ...guard, reviewHandler('reject'));

    app.post('/api/admin/settings', ...guard, async (req, res) => {
        try {
            const result = await siteSettings.update({
                adminId: req.user.id, // from the verified token, never the body
                templeNameEn: req.body?.temple_name_en,
                templeNameKn: req.body?.temple_name_kn,
            });
            if (!result.ok) return sendError(res, result);

            console.log(`[admin] ${req.user.id} updated the temple name`);
            res.json({ settings: result.settings });
        } catch (err) {
            console.error('Admin settings update failed:', err?.code || err?.message || 'unknown');
            res.status(500).json({ error: { code: 'internal_error' } });
        }
    });
}

export default registerAdminRoutes;
