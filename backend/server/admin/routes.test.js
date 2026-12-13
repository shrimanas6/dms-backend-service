// HTTP contract of the donation and admin endpoints, on a real Express app.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import { registerAdminRoutes, createRequireAdmin } from './routes.js';
import { registerDonationRoutes } from '../payments/routes.js';

const DEVOTEE = { id: '11111111-2222-4333-8444-555555555555', email: 'devotee@example.com' };
const ADMIN = { id: '99999999-8888-4777-8666-555555555555', email: 'office@example.com' };
const DONATION_ID = '3f2b8c1e-4a5d-4e6f-9a7b-1c2d3e4f5a6b';

/** Bearer tokens the fake auth understands. */
const TOKENS = { devotee: DEVOTEE, admin: ADMIN };

function fakeRequireAuth(req, res, next) {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const user = TOKENS[token];
    if (!user) return res.status(401).json({ error: { code: 'unauthenticated' } });
    req.user = user;
    return next();
}

/** Only answers the admin_users lookup. */
function fakeSupabaseForAdminCheck() {
    return {
        from() {
            let userId = null;
            const builder = {
                select: () => builder,
                eq: (_col, value) => { userId = value; return builder; },
                maybeSingle: async () => ({ data: userId === ADMIN.id ? { user_id: ADMIN.id } : null, error: null }),
            };
            return builder;
        },
    };
}

const donationRow = {
    id: DONATION_ID,
    user_id: DEVOTEE.id,
    status: 'pending',
    amount_paise: 50_100,
    currency: 'INR',
    utr_number: null,
    created_at: '2026-12-09T09:00:00Z',
    payment_channel: 'manual_upi',
    rejection_reason: null,
};

let server;
let baseUrl;
let calls;
let nextResult;
const alerts = [];
const emails = [];

const donations = {
    async submit(input) { calls.push(['submit', input]); return nextResult ?? { ok: true, donation: donationRow }; },
    async review(input) { calls.push(['review', input]); return nextResult ?? { ok: true, donation: donationRow, unchanged: false }; },
    async list(input) { calls.push(['list', input]); return nextResult ?? { ok: true, items: [], total: 0, page: 1, pageSize: 25 }; },
    async exportRows(input) { calls.push(['exportRows', input]); return nextResult ?? { ok: true, items: [], truncated: false }; },
    async summary() { return { pending: { count: 1, amount_paise: 100 } }; },
    async loadDevotee() { return { name: 'Ramesh', email: DEVOTEE.email }; },
};

const siteSettings = {
    async update(input) {
        calls.push(['updateSettings', input]);
        return nextResult ?? {
            ok: true,
            settings: { temple_name_en: input.templeNameEn, temple_name_kn: input.templeNameKn ?? null, updated_at: '2026-12-09T10:00:00Z' },
        };
    },
};

beforeAll(async () => {
    const app = express();
    app.use(express.json());
    registerDonationRoutes(app, {
        requireAuth: fakeRequireAuth,
        donations,
        sendAdminAlert: (subject, detail) => alerts.push({ subject, detail }),
        frontendUrl: 'https://temple.example',
    });
    registerAdminRoutes(app, {
        requireAuth: fakeRequireAuth,
        requireAdmin: createRequireAdmin({ supabaseAdmin: fakeSupabaseForAdminCheck() }),
        donations,
        siteSettings,
        sendDonorEmail: async (message) => { emails.push(message); return { result: 'sent' }; },
        frontendUrl: 'https://temple.example',
        now: () => Date.parse('2026-12-09T10:00:00Z'),
    });
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
    calls = [];
    nextResult = null;
    alerts.length = 0;
    emails.length = 0;
});

async function http(method, path, { as, body } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (as) headers.Authorization = `Bearer ${as}`;
    const sendBody = body && method !== 'GET';
    const res = await fetch(`${baseUrl}${path}`, { method, headers, body: sendBody ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* CSV */ }
    return { status: res.status, json, text, headers: res.headers };
}

/** Lets fire-and-forget work (the devotee email) finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('POST /api/donations', () => {
    it('requires sign-in', async () => {
        expect((await http('POST', '/api/donations', { body: { amount: '500' } })).status).toBe(401);
    });

    it('takes the user from the token, not the body, and ignores any UTR sent', async () => {
        const res = await http('POST', '/api/donations', {
            as: 'devotee',
            body: { amount: '501', utr_number: '412345678901', user_id: ADMIN.id },
        });
        expect(res.status).toBe(201);
        expect(calls[0]).toEqual(['submit', { userId: DEVOTEE.id, amount: '501' }]);
        expect(res.json.donation).toEqual({
            id: DONATION_ID, status: 'pending', amount_paise: 50_100, currency: 'INR',
            created_at: '2026-12-09T09:00:00Z',
        });
    });

    it('alerts the temple office with a link to the dashboard', async () => {
        await http('POST', '/api/donations', { as: 'devotee', body: { amount: '501' } });
        expect(alerts).toHaveLength(1);
        expect(alerts[0].detail).toMatchObject({ amount: 'Rs. 501.00', review_at: 'https://temple.example/admin' });
        expect(alerts[0].detail).not.toHaveProperty('upi_reference');
    });

    it('maps validation errors to 400 without alerting the office', async () => {
        nextResult = { ok: false, code: 'invalid_amount' };
        expect(await http('POST', '/api/donations', { as: 'devotee', body: {} }))
            .toMatchObject({ status: 400, json: { error: { code: 'invalid_amount' } } });

        nextResult = { ok: false, code: 'amount_out_of_range' };
        expect(await http('POST', '/api/donations', { as: 'devotee', body: { amount: '0.5' } }))
            .toMatchObject({ status: 400, json: { error: { code: 'amount_out_of_range' } } });
        expect(alerts).toHaveLength(0);
    });
});

describe('admin gate', () => {
    const adminRoutes = [
        ['GET', '/api/admin/me'],
        ['GET', '/api/admin/summary'],
        ['GET', '/api/admin/donations'],
        ['GET', '/api/admin/donations/export'],
        ['POST', `/api/admin/donations/${DONATION_ID}/verify`],
        ['POST', `/api/admin/donations/${DONATION_ID}/reject`],
        ['POST', '/api/admin/settings'],
    ];

    it.each(adminRoutes)('%s %s needs sign-in', async (method, path) => {
        expect((await http(method, path)).status).toBe(401);
    });

    it.each(adminRoutes)('%s %s is forbidden to a devotee', async (method, path) => {
        const res = await http(method, path, { as: 'devotee', body: { reason: 'x' } });
        expect(res.status).toBe(403);
        expect(res.json).toEqual({ error: { code: 'forbidden' } });
        expect(calls).toHaveLength(0);
    });

    it('admits an admin', async () => {
        expect(await http('GET', '/api/admin/me', { as: 'admin' })).toMatchObject({ status: 200, json: { is_admin: true } });
    });
});

describe('admin list and export', () => {
    it('passes the filters through and defaults to the pending tab', async () => {
        await http('GET', '/api/admin/donations?q=ramesh&from=2026-12-01&to=2026-12-09&page=2', { as: 'admin' });
        expect(calls[0]).toEqual(['list', { status: 'pending', q: 'ramesh', from: '2026-12-01', to: '2026-12-09', page: '2' }]);
    });

    it('ignores repeated query parameters', async () => {
        await http('GET', '/api/admin/donations?status=paid&status=all', { as: 'admin' });
        expect(calls[0][1].status).toBe('pending');
    });

    it('maps a bad filter to 400', async () => {
        nextResult = { ok: false, code: 'invalid_date' };
        expect((await http('GET', '/api/admin/donations?from=x', { as: 'admin' })).status).toBe(400);
    });

    it('downloads a CSV named for the IST date', async () => {
        const res = await http('GET', '/api/admin/donations/export?status=paid', { as: 'admin' });
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toMatch(/^text\/csv/);
        expect(res.headers.get('content-disposition')).toBe('attachment; filename="donations-2026-12-09.csv"');
        expect(res.headers.get('x-export-truncated')).toBe('false');
        expect(res.text).toContain('UPI reference');
        expect(calls[0]).toEqual(['exportRows', { status: 'paid', q: '', from: '', to: '' }]);
    });
});

describe('admin review', () => {
    it('verifies as the signed-in admin and emails the devotee', async () => {
        const res = await http('POST', `/api/admin/donations/${DONATION_ID}/verify`, { as: 'admin', body: {} });
        expect(res.status).toBe(200);
        expect(calls[0]).toEqual(['review', { donationId: DONATION_ID, adminId: ADMIN.id, action: 'verify', reason: undefined }]);

        await settle();
        expect(emails).toHaveLength(1);
        expect(emails[0]).toMatchObject({ to: DEVOTEE.email, subject: 'Your donation has been received' });
    });

    it('rejects with the reason from the body', async () => {
        await http('POST', `/api/admin/donations/${DONATION_ID}/reject`, { as: 'admin', body: { reason: 'Not in statement' } });
        expect(calls[0][1]).toMatchObject({ action: 'reject', reason: 'Not in statement' });
    });

    it('does not email the devotee again for a repeated click', async () => {
        nextResult = { ok: true, donation: donationRow, unchanged: true };
        const res = await http('POST', `/api/admin/donations/${DONATION_ID}/verify`, { as: 'admin', body: {} });
        expect(res.json.unchanged).toBe(true);
        await settle();
        expect(emails).toHaveLength(0);
    });

    it('maps review errors to status codes', async () => {
        const cases = [
            [{ ok: false, code: 'not_found' }, 404],
            [{ ok: false, code: 'reason_required' }, 400],
            [{ ok: false, code: 'invalid_state', status: 'refunded' }, 409],
            [{ ok: false, code: 'not_reviewable' }, 409],
            [{ ok: false, code: 'utr_in_use' }, 409],
        ];
        for (const [result, status] of cases) {
            nextResult = result;
            const res = await http('POST', `/api/admin/donations/${DONATION_ID}/verify`, { as: 'admin', body: {} });
            expect(res.status).toBe(status);
            expect(res.json.error.code).toBe(result.code);
        }
    });
});

describe('POST /api/admin/settings', () => {
    it('saves the temple name as the signed-in admin', async () => {
        const res = await http('POST', '/api/admin/settings', {
            as: 'admin',
            body: { temple_name_en: 'Sri Temple', temple_name_kn: 'ಶ್ರೀ ದೇವಸ್ಥಾನ', updated_by: DEVOTEE.id },
        });
        expect(res.status).toBe(200);
        expect(calls[0]).toEqual(['updateSettings', {
            adminId: ADMIN.id, templeNameEn: 'Sri Temple', templeNameKn: 'ಶ್ರೀ ದೇವಸ್ಥಾನ',
        }]);
        expect(res.json.settings).toMatchObject({ temple_name_en: 'Sri Temple', temple_name_kn: 'ಶ್ರೀ ದೇವಸ್ಥಾನ' });
    });

    it('returns 400 with the invalid field', async () => {
        nextResult = { ok: false, code: 'invalid_temple_name', field: 'temple_name_en' };
        expect(await http('POST', '/api/admin/settings', { as: 'admin', body: { temple_name_en: '' } }))
            .toMatchObject({ status: 400, json: { error: { code: 'invalid_temple_name', field: 'temple_name_en' } } });
    });
});
