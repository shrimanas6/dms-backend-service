// Donation service: submission, verification and the admin list.

import { describe, it, expect } from 'vitest';
import {
    createDonationService,
    parseAmountPaise,
    parseSearch,
    parseDateRange,
    istDayStartIso,
    istMonthStartIso,
    formatIst,
    buildReviewEmail,
    receiptFields,
    toCsv,
    MAX_REASON_LENGTH,
    PAGE_SIZE,
} from './donations.js';

const DONATION_ID = '3f2b8c1e-4a5d-4e6f-9a7b-1c2d3e4f5a6b';
const USER_ID = '11111111-2222-4333-8444-555555555555';
const ADMIN_ID = '99999999-8888-4777-8666-555555555555';
const NOW = Date.parse('2026-12-09T10:00:00Z'); // 15:30 IST

/**
 * Supabase query-builder double.
 *
 * Every chained call is recorded on a spec. `handle(spec)` receives the finished
 * spec and returns { data, error, count }. The builder is thenable, so it
 * resolves whether the chain ends in .single(), .maybeSingle() or a bare await.
 */
function fakeSupabase(handle, rpcHandle = () => ({ data: null, error: null })) {
    const specs = [];
    const rpcCalls = [];
    return {
        specs,
        rpcCalls,
        rpc: async (name, args) => {
            rpcCalls.push({ name, args });
            return rpcHandle(name, args);
        },
        from(table) {
            const spec = { table, op: 'select', payload: null, calls: [] };
            specs.push(spec);
            const resolve = () => Promise.resolve(handle(spec) ?? { data: null, error: null });
            const builder = new Proxy({}, {
                get(_, prop) {
                    if (prop === 'then') return (ok, fail) => resolve().then(ok, fail);
                    if (prop === 'single' || prop === 'maybeSingle') return () => resolve();
                    return (...args) => {
                        if (prop === 'insert' || prop === 'update') {
                            spec.op = prop;
                            spec.payload = args[0];
                        } else {
                            spec.calls.push([prop, ...args]);
                        }
                        return builder;
                    };
                },
            });
            return builder;
        },
    };
}

function call(spec, name) {
    return spec.calls.filter((c) => c[0] === name);
}

function row(overrides = {}) {
    return {
        id: DONATION_ID,
        user_id: USER_ID,
        amount: 501,
        amount_paise: 50_100,
        currency: 'INR',
        status: 'pending',
        payment_channel: 'manual_upi',
        utr_number: null,
        transaction_id: null,
        created_at: '2026-12-09T09:00:00Z',
        paid_at: null,
        reviewed_by: null,
        reviewed_at: null,
        rejection_reason: null,
        ...overrides,
    };
}

/* ------------------------------ Pure helpers ------------------------------ */

describe('parseAmountPaise', () => {
    it('converts rupees to paise', () => {
        expect(parseAmountPaise('501')).toEqual({ ok: true, paise: 50_100 });
        expect(parseAmountPaise('0.1')).toMatchObject({ ok: false, code: 'amount_out_of_range' });
        expect(parseAmountPaise(' 1.50 ')).toEqual({ ok: true, paise: 150 });
        expect(parseAmountPaise(250)).toEqual({ ok: true, paise: 25_000 });
    });

    it('rejects anything that is not a plain amount', () => {
        for (const bad of ['', '-5', '1e3', '12.345', 'abc', null, undefined, '10,000']) {
            expect(parseAmountPaise(bad)).toMatchObject({ ok: false, code: 'invalid_amount' });
        }
    });

    it('enforces Rs 1 to Rs 1,00,000', () => {
        expect(parseAmountPaise('0.99')).toMatchObject({ code: 'amount_out_of_range' });
        expect(parseAmountPaise('1')).toEqual({ ok: true, paise: 100 });
        expect(parseAmountPaise('100000')).toEqual({ ok: true, paise: 10_000_000 });
        expect(parseAmountPaise('100000.01')).toMatchObject({ code: 'amount_out_of_range' });
    });
});

describe('parseSearch', () => {
    it('treats a number as a mobile number or an older UTR', () => {
        expect(parseSearch('9876')).toEqual({ kind: 'number', value: '9876' });
        expect(parseSearch('98765 43210')).toEqual({ kind: 'number', value: '9876543210' });
        expect(parseSearch('+91 98765-43210')).toEqual({ kind: 'number', value: '919876543210' });
    });

    it('keeps names, emails and Kannada text', () => {
        expect(parseSearch('Ramesh K')).toEqual({ kind: 'text', value: 'Ramesh K' });
        expect(parseSearch('ramesh.k@example.com')).toEqual({ kind: 'text', value: 'ramesh.k@example.com' });
        expect(parseSearch('ರಮೇಶ')).toEqual({ kind: 'text', value: 'ರಮೇಶ' });
    });

    it('strips characters that could break out of a PostgREST or() filter', () => {
        const parsed = parseSearch('a"),status.eq.paid,(name.ilike."x');
        expect(parsed.kind).toBe('text');
        expect(parsed.value).not.toMatch(/[",()]/);
    });

    it('ignores empty or one-character searches', () => {
        expect(parseSearch('')).toEqual({ kind: 'none' });
        expect(parseSearch('  ')).toEqual({ kind: 'none' });
        expect(parseSearch('a')).toEqual({ kind: 'none' });
        expect(parseSearch('%%')).toEqual({ kind: 'none' });
    });
});

describe('India-time dates', () => {
    it('starts a day at midnight IST', () => {
        expect(istDayStartIso('2026-12-09')).toBe('2026-12-08T18:30:00.000Z');
    });

    it('rejects dates that do not exist', () => {
        expect(istDayStartIso('2026-02-30')).toBeNull();
        expect(istDayStartIso('2026-13-01')).toBeNull();
        expect(istDayStartIso('09-12-2026')).toBeNull();
    });

    it('starts the month in IST, not UTC', () => {
        // 1 Jan 03:00 IST is still 31 Dec in UTC.
        expect(istMonthStartIso(Date.parse('2026-12-31T21:30:00Z'))).toBe('2026-12-31T18:30:00.000Z');
        expect(istMonthStartIso(NOW)).toBe('2026-11-30T18:30:00.000Z');
    });

    it('makes the "to" date inclusive', () => {
        expect(parseDateRange('2026-12-01', '2026-12-09')).toEqual({
            ok: true,
            gte: '2026-11-30T18:30:00.000Z',
            lt: '2026-12-09T18:30:00.000Z',
        });
        expect(parseDateRange('', '')).toEqual({ ok: true, gte: null, lt: null });
        expect(parseDateRange('2026-12-09', '2026-12-01')).toEqual({ ok: false, code: 'invalid_date' });
        expect(parseDateRange('yesterday', '')).toEqual({ ok: false, code: 'invalid_date' });
    });

    it('formats instants in IST', () => {
        expect(formatIst('2026-12-09T18:45:00Z')).toBe('10-12-2026 00:15');
        expect(formatIst(null)).toBe('');
    });
});

describe('buildReviewEmail', () => {
    it('thanks the devotee on verification', () => {
        const mail = buildReviewEmail({
            action: 'verify', name: 'Ramesh', amountPaise: 150_000, utr: null,
            frontendUrl: 'https://temple.example/',
        });
        expect(mail.subject).toMatch(/received/i);
        expect(mail.text).toContain('Namaste Ramesh');
        expect(mail.text).toContain('Rs. 1,500.00');
        expect(mail.text).not.toContain('UPI reference');
        expect(mail.text).toContain('https://temple.example/history');
    });

    it('still quotes the UTR of an older donation', () => {
        const mail = buildReviewEmail({ action: 'verify', name: 'Ramesh', amountPaise: 150_000, utr: '412345678901' });
        expect(mail.text).toContain('(UPI reference 412345678901)');
    });

    it('gives the reason on rejection', () => {
        const mail = buildReviewEmail({
            action: 'reject', name: '', amountPaise: 50_100, reason: 'Amount does not match',
        });
        expect(mail.text).toContain('Namaste Devotee');
        expect(mail.text).toContain('Rs. 501.00 with a payment');
        expect(mail.text).toContain('Reason: Amount does not match');
        expect(mail.text).not.toMatch(/reference number/i);
    });
});

describe('receipt rows', () => {
    it('leaves out the UPI reference when the donation has none', () => {
        const labels = (utr) => receiptFields({ amountPaise: 100, utr, receiptNumber: 'SBT/2026-27/00001' }).map(([l]) => l);
        expect(labels(null)).not.toContain('UPI reference');
        expect(labels('412345678901')).toContain('UPI reference');
    });
});

describe('toCsv', () => {
    it('writes one header and one line per donation', () => {
        const csv = toCsv([{
            ...row({ status: 'paid', reviewed_at: '2026-12-09T10:00:00Z' }),
            devotee: { name: 'Ramesh', email: 'r@example.com', phone: '9876543210' },
            reviewer: { name: 'Office' },
        }]);
        const lines = csv.replace(/^﻿/, '').trim().split('\r\n');
        expect(lines).toHaveLength(2);
        expect(lines[1]).toBe(
            '"09-12-2026 14:30","Ramesh","r@example.com","9876543210","501.00","",' +
            '"Verified","09-12-2026 15:30","Office","","UPI (manual)"',
        );
    });

    it('keeps the UTR of an older donation', () => {
        const csv = toCsv([{ ...row({ utr_number: '412345678901' }), devotee: null, reviewer: null }]);
        expect(csv).toContain('"501.00","412345678901"');
    });

    it('defuses spreadsheet formulas and escapes quotes', () => {
        const csv = toCsv([{ ...row(), devotee: { name: '=HYPERLINK("http://x")', email: '', phone: '' } }]);
        expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`);
    });

    it('starts with a UTF-8 BOM for Excel', () => {
        expect(toCsv([]).charCodeAt(0)).toBe(0xfeff);
    });
});

/* --------------------------------- submit -------------------------------- */

describe('submit', () => {
    it('records a pending manual UPI donation with no reference', async () => {
        const supabaseAdmin = fakeSupabase((spec) => ({ data: { ...row(), ...spec.payload }, error: null }));
        const service = createDonationService({ supabaseAdmin, now: () => NOW });

        const result = await service.submit({ userId: USER_ID, amount: '501' });

        expect(result.ok).toBe(true);
        const [spec] = supabaseAdmin.specs;
        expect(spec.op).toBe('insert');
        expect(spec.payload).toMatchObject({
            user_id: USER_ID,
            amount: 501,
            amount_paise: 50_100,
            payment_channel: 'manual_upi',
            status: 'pending',
        });
        expect(spec.payload).not.toHaveProperty('utr_number');
        expect(spec.payload).not.toHaveProperty('transaction_id');
    });

    it('never writes a status other than pending', async () => {
        const supabaseAdmin = fakeSupabase((spec) => ({ data: spec.payload, error: null }));
        const service = createDonationService({ supabaseAdmin });
        await service.submit({ userId: USER_ID, amount: '10' });
        expect(supabaseAdmin.specs[0].payload.status).toBe('pending');
        expect(supabaseAdmin.specs[0].payload).not.toHaveProperty('paid_at');
    });

    it('validates before touching the database', async () => {
        const supabaseAdmin = fakeSupabase(() => ({ data: null, error: null }));
        const service = createDonationService({ supabaseAdmin });

        expect(await service.submit({ userId: USER_ID, amount: 'abc' }))
            .toEqual({ ok: false, code: 'invalid_amount' });
        expect(await service.submit({ userId: USER_ID, amount: '0.5' }))
            .toEqual({ ok: false, code: 'amount_out_of_range' });
        expect(supabaseAdmin.specs).toHaveLength(0);
    });

    it('throws database errors', async () => {
        const supabaseAdmin = fakeSupabase(() => ({ data: null, error: { code: '23514', message: 'check violation' } }));
        const service = createDonationService({ supabaseAdmin });
        await expect(service.submit({ userId: USER_ID, amount: '500' })).rejects.toMatchObject({ code: '23514' });
    });
});

/* --------------------------------- review -------------------------------- */

/** SELECTs return `current`; UPDATEs return `updated` (null = no row matched). */
function reviewHarness({ updated, current = null, updateError = null }) {
    const supabaseAdmin = fakeSupabase((spec) => {
        if (spec.op === 'update') return { data: updated, error: updateError };
        return { data: current, error: null };
    });
    return { supabaseAdmin, service: createDonationService({ supabaseAdmin, now: () => NOW }) };
}

describe('review: verify', () => {
    it('moves pending or rejected to paid, guarded in the WHERE clause', async () => {
        const { supabaseAdmin, service } = reviewHarness({ updated: row({ status: 'paid' }) });

        const result = await service.review({ donationId: DONATION_ID, adminId: ADMIN_ID, action: 'verify' });

        expect(result).toMatchObject({ ok: true, unchanged: false });
        const [spec] = supabaseAdmin.specs;
        expect(spec.payload).toEqual({
            status: 'paid',
            paid_at: new Date(NOW).toISOString(),
            reviewed_by: ADMIN_ID,
            reviewed_at: new Date(NOW).toISOString(),
            rejection_reason: null,
        });
        expect(call(spec, 'eq')).toEqual([['eq', 'id', DONATION_ID], ['eq', 'payment_channel', 'manual_upi']]);
        expect(call(spec, 'in')).toEqual([['in', 'status', ['pending', 'rejected']]]);
    });

    it('treats a repeated verify as success without a second change', async () => {
        const { service } = reviewHarness({ updated: null, current: row({ status: 'paid' }) });
        expect(await service.review({ donationId: DONATION_ID, adminId: ADMIN_ID, action: 'verify' }))
            .toMatchObject({ ok: true, unchanged: true });
    });

    it('refuses to touch a Razorpay donation', async () => {
        const { service } = reviewHarness({ updated: null, current: row({ payment_channel: 'razorpay', status: 'paid' }) });
        expect(await service.review({ donationId: DONATION_ID, adminId: ADMIN_ID, action: 'reject', reason: 'x' }))
            .toEqual({ ok: false, code: 'not_reviewable' });
    });

    it('refuses to verify a refunded donation', async () => {
        const { service } = reviewHarness({ updated: null, current: row({ status: 'refunded' }) });
        expect(await service.review({ donationId: DONATION_ID, adminId: ADMIN_ID, action: 'verify' }))
            .toEqual({ ok: false, code: 'invalid_state', status: 'refunded' });
    });

    it('reports a UTR another live donation has claimed since', async () => {
        const { service } = reviewHarness({
            updated: null,
            updateError: { code: '23505', message: 'duplicate key value violates unique constraint "donations_utr_active_key"' },
        });
        expect(await service.review({ donationId: DONATION_ID, adminId: ADMIN_ID, action: 'verify' }))
            .toEqual({ ok: false, code: 'utr_in_use' });
    });

    it('returns not_found for an unknown or malformed id', async () => {
        const { supabaseAdmin, service } = reviewHarness({ updated: null, current: null });
        expect(await service.review({ donationId: DONATION_ID, adminId: ADMIN_ID, action: 'verify' }))
            .toEqual({ ok: false, code: 'not_found' });

        const before = supabaseAdmin.specs.length;
        expect(await service.review({ donationId: 'not-a-uuid', adminId: ADMIN_ID, action: 'verify' }))
            .toEqual({ ok: false, code: 'not_found' });
        expect(supabaseAdmin.specs).toHaveLength(before);
    });
});

describe('review: reject', () => {
    it('moves pending or paid to rejected with the reason', async () => {
        const { supabaseAdmin, service } = reviewHarness({ updated: row({ status: 'rejected' }) });

        await service.review({ donationId: DONATION_ID, adminId: ADMIN_ID, action: 'reject', reason: '  Not in statement  ' });

        const [spec] = supabaseAdmin.specs;
        expect(spec.payload).toMatchObject({ status: 'rejected', paid_at: null, rejection_reason: 'Not in statement' });
        expect(call(spec, 'in')).toEqual([['in', 'status', ['pending', 'paid']]]);
    });

    it('requires a reason the devotee can read', async () => {
        const { supabaseAdmin, service } = reviewHarness({ updated: null });
        expect(await service.review({ donationId: DONATION_ID, adminId: ADMIN_ID, action: 'reject', reason: '   ' }))
            .toEqual({ ok: false, code: 'reason_required' });
        expect(await service.review({
            donationId: DONATION_ID, adminId: ADMIN_ID, action: 'reject', reason: 'x'.repeat(MAX_REASON_LENGTH + 1),
        })).toEqual({ ok: false, code: 'reason_too_long' });
        expect(supabaseAdmin.specs).toHaveLength(0);
    });

    it('rejects unknown actions', async () => {
        const { service } = reviewHarness({ updated: null });
        expect(await service.review({ donationId: DONATION_ID, adminId: ADMIN_ID, action: 'refund' }))
            .toEqual({ ok: false, code: 'invalid_action' });
    });
});

/* ---------------------------------- list ---------------------------------- */

describe('list', () => {
    function listHarness({ donations = [row()], profiles = [], count } = {}) {
        const supabaseAdmin = fakeSupabase((spec) => {
            if (spec.table === 'donations') return { data: donations, error: null, count: count ?? donations.length };
            return { data: profiles, error: null };
        });
        return { supabaseAdmin, service: createDonationService({ supabaseAdmin, now: () => NOW }) };
    }

    it('shows the pending queue oldest first, a page at a time', async () => {
        const { supabaseAdmin, service } = listHarness({ count: 60 });
        const result = await service.list({ status: 'pending', page: '3' });

        expect(result).toMatchObject({ ok: true, total: 60, page: 3, pageSize: PAGE_SIZE });
        const spec = supabaseAdmin.specs.find((s) => s.table === 'donations');
        expect(call(spec, 'in')).toEqual([['in', 'status', ['pending']]]);
        expect(call(spec, 'order')).toEqual([['order', 'created_at', { ascending: true }]]);
        expect(call(spec, 'range')).toEqual([['range', 2 * PAGE_SIZE, 3 * PAGE_SIZE - 1]]);
    });

    it('shows other tabs newest first, and "all" without a status filter', async () => {
        const { supabaseAdmin, service } = listHarness();
        await service.list({ status: 'all' });
        const spec = supabaseAdmin.specs.find((s) => s.table === 'donations');
        expect(call(spec, 'in')).toEqual([]);
        expect(call(spec, 'order')).toEqual([['order', 'created_at', { ascending: false }]]);
    });

    it('attaches the devotee and the reviewer', async () => {
        const { service } = listHarness({
            donations: [row({ status: 'paid', reviewed_by: ADMIN_ID })],
            profiles: [
                { id: USER_ID, name: 'Ramesh', email: 'r@example.com', phone: null },
                { id: ADMIN_ID, name: 'Office', email: 'o@example.com', phone: null },
            ],
        });
        const { items } = await service.list({ status: 'paid' });
        expect(items[0].devotee).toEqual({ name: 'Ramesh', email: 'r@example.com', phone: null });
        expect(items[0].reviewer).toEqual({ name: 'Office' });
    });

    it('searches mobile numbers, and the UTRs of older donations', async () => {
        const { supabaseAdmin, service } = listHarness({ profiles: [{ id: USER_ID }] });
        await service.list({ status: 'all', q: '98765' });

        const [profileSpec, donationSpec] = supabaseAdmin.specs;
        expect(profileSpec.table).toBe('profiles');
        expect(call(profileSpec, 'like')).toEqual([['like', 'phone', '%98765%']]);
        expect(call(donationSpec, 'or')).toEqual([['or', `utr_number.like.98765%,user_id.in.(${USER_ID})`]]);
    });

    it('finds a mobile number typed with the country code', async () => {
        const { supabaseAdmin, service } = listHarness({ profiles: [{ id: USER_ID }] });
        await service.list({ status: 'all', q: '+91 98765 43210' });
        expect(call(supabaseAdmin.specs[0], 'like')).toEqual([['like', 'phone', '%9876543210%']]);
    });

    it('still searches UTRs when no mobile number matches', async () => {
        const { supabaseAdmin, service } = listHarness({ profiles: [] });
        await service.list({ status: 'all', q: '4123' });
        const spec = supabaseAdmin.specs.find((s) => s.table === 'donations');
        expect(call(spec, 'like')).toEqual([['like', 'utr_number', '4123%']]);
        expect(call(spec, 'or')).toEqual([]);
    });

    it('searches devotees by name or email, then filters donations by them', async () => {
        const { supabaseAdmin, service } = listHarness({ profiles: [{ id: USER_ID }] });
        await service.list({ status: 'all', q: 'ramesh' });

        const [profileSpec, donationSpec] = supabaseAdmin.specs;
        expect(profileSpec.table).toBe('profiles');
        expect(call(profileSpec, 'or')).toEqual([['or', 'name.ilike."%ramesh%",email.ilike."%ramesh%"']]);
        expect(call(donationSpec, 'in')).toEqual([['in', 'user_id', [USER_ID]]]);
    });

    it('returns an empty page without querying donations when no devotee matches', async () => {
        const { supabaseAdmin, service } = listHarness({ profiles: [] });
        const result = await service.list({ status: 'all', q: 'nobody' });
        expect(result).toMatchObject({ ok: true, items: [], total: 0 });
        expect(supabaseAdmin.specs.some((s) => s.table === 'donations')).toBe(false);
    });

    it('applies an IST date range on the submission time', async () => {
        const { supabaseAdmin, service } = listHarness();
        await service.list({ status: 'all', from: '2026-12-01', to: '2026-12-09' });
        const spec = supabaseAdmin.specs.find((s) => s.table === 'donations');
        expect(call(spec, 'gte')).toEqual([['gte', 'created_at', '2026-11-30T18:30:00.000Z']]);
        expect(call(spec, 'lt')).toEqual([['lt', 'created_at', '2026-12-09T18:30:00.000Z']]);
    });

    it('rejects an unknown tab or a bad date', async () => {
        const { service } = listHarness();
        expect(await service.list({ status: 'everything' })).toEqual({ ok: false, code: 'invalid_status' });
        expect(await service.list({ status: 'all', from: 'last week' })).toEqual({ ok: false, code: 'invalid_date' });
    });
});

describe('exportRows', () => {
    it('pages through results 1,000 rows at a time', async () => {
        let page = 0;
        const supabaseAdmin = fakeSupabase((spec) => {
            if (spec.table === 'profiles') return { data: [], error: null };
            page += 1;
            const size = page < 3 ? 1000 : 10;
            return { data: Array.from({ length: size }, () => row()), error: null };
        });
        const service = createDonationService({ supabaseAdmin });

        const result = await service.exportRows({ status: 'all' });

        expect(result.ok).toBe(true);
        expect(result.items).toHaveLength(2010);
        expect(result.truncated).toBe(false);
        const ranges = supabaseAdmin.specs.filter((s) => s.table === 'donations').map((s) => call(s, 'range')[0]);
        expect(ranges).toEqual([['range', 0, 999], ['range', 1000, 1999], ['range', 2000, 2999]]);
    });
});

describe('summary', () => {
    it('asks the database for totals from the start of the IST month', async () => {
        const supabaseAdmin = fakeSupabase(
            () => ({ data: null, error: null }),
            () => ({
                data: [{
                    pending_count: 2, pending_paise: 60_000,
                    month_count: 5, month_paise: 250_000,
                    total_count: 40, total_paise: 2_000_000,
                }],
                error: null,
            }),
        );
        const service = createDonationService({ supabaseAdmin, now: () => NOW });

        expect(await service.summary()).toEqual({
            pending: { count: 2, amount_paise: 60_000 },
            this_month: { count: 5, amount_paise: 250_000 },
            all_time: { count: 40, amount_paise: 2_000_000 },
        });
        expect(supabaseAdmin.rpcCalls).toEqual([
            { name: 'admin_donation_stats', args: { p_month_start: '2026-11-30T18:30:00.000Z' } },
        ]);
    });
});
