// Devotee donation endpoint.
//
//   POST /api/donations                { amount }  -> 201 { donation }
//   GET  /api/donations/:id/receipt    the devotee's own receipt PDF (verified donations only)
//
// The devotee has already paid from their own UPI app. This records the amount
// as 'pending' and alerts the temple office, who match it to the credit in the
// temple's UPI app or bank statement by name, mobile number and amount, in the
// admin dashboard (see admin/routes.js). Nothing on this path can mark a
// donation paid.
//
// Errors use the { error: { code } } shape so the frontend can show a translated
// message:
//   400 invalid_amount | amount_out_of_range
//   429 rate_limited

import { createRateLimiter, createRateLimitMiddleware } from '../notifications/rate-limiter.js';
import { formatRupees, receiptFilename } from './donations.js';
import { buildReceiptPdf } from './receipt-pdf.js';

/** The fields a devotee may see about their own donation. */
export function publicDonation(row) {
    return {
        id: row.id,
        status: row.status,
        amount_paise: row.amount_paise,
        currency: row.currency ?? 'INR',
        created_at: row.created_at,
    };
}

/**
 * @param {import('express').Express} app
 * @param {object} deps
 * @param {import('express').RequestHandler} deps.requireAuth
 * @param {ReturnType<import('./donations.js').createDonationService>} deps.donations
 * @param {(subject: string, detail: object) => void} deps.sendAdminAlert  Fire-and-forget.
 * @param {string} deps.frontendUrl
 */
export function registerDonationRoutes(app, { requireAuth, donations, sendAdminAlert, frontendUrl }) {
    // Every submission is work for a person in the temple office, so keep it tight.
    const submitRateLimit = createRateLimitMiddleware({
        limiter: createRateLimiter({ limit: 5, windowMs: 60_000 }),
        getKey: (req) => req.user?.id,
    });

    app.post('/api/donations', requireAuth, submitRateLimit, async (req, res) => {
        try {
            const result = await donations.submit({
                userId: req.user.id, // from the verified token, never the body
                amount: req.body?.amount,
            });

            if (!result.ok) return res.status(400).json({ error: { code: result.code } });

            const donation = result.donation;
            sendAdminAlert('New donation awaiting verification', {
                amount: `Rs. ${formatRupees(donation.amount_paise)}`,
                devotee: req.user.email ?? req.user.id,
                submitted_at: donation.created_at,
                review_at: `${String(frontendUrl ?? '').replace(/\/+$/, '')}/admin`,
            });

            return res.status(201).json({ donation: publicDonation(donation) });
        } catch (err) {
            console.error('Donation submission failed:', err?.code || err?.message || 'unknown');
            return res.status(500).json({ error: { code: 'internal_error' } });
        }
    });

    // Building a PDF costs some CPU, so downloads get their own per-user limit.
    const receiptRateLimit = createRateLimitMiddleware({
        limiter: createRateLimiter({ limit: 20, windowMs: 60_000 }),
        getKey: (req) => req.user?.id,
    });

    // The devotee's own receipt, for the Download button on the History page.
    app.get('/api/donations/:id/receipt', requireAuth, receiptRateLimit, async (req, res) => {
        try {
            const result = await donations.getReceipt({ donationId: req.params.id, userId: req.user.id });
            if (!result.ok) return res.status(404).json({ error: { code: 'not_found' } });

            const { donation, devotee } = result;
            const pdf = await buildReceiptPdf({
                name: devotee?.name,
                email: devotee?.email ?? req.user.email,
                amountPaise: donation.amount_paise,
                utr: donation.utr_number,
                receiptNumber: donation.receipt_number,
                paidAt: donation.paid_at,
                submittedAt: donation.created_at,
            });

            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', `attachment; filename="${receiptFilename(donation.receipt_number)}"`);
            res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
            res.setHeader('Cache-Control', 'private, no-store');
            return res.send(pdf);
        } catch (err) {
            console.error('Receipt download failed:', err?.code || err?.message || 'unknown');
            return res.status(500).json({ error: { code: 'internal_error' } });
        }
    });
}

export default registerDonationRoutes;
