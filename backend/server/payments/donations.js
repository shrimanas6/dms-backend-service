// Manual UPI donations.
//
// Devotees pay straight into the temple's own UPI ID, then tap "I have paid",
// which records the amount. Nothing here can confirm a payment by itself: a
// person in the temple office finds the credit in the temple's UPI app or bank
// statement by the devotee's name, mobile number and the amount, and verifies or
// rejects the donation.
//
// Donations submitted before 20261212120000_donations_without_utr.sql also carry
// the 12-digit UPI reference (UTR) the devotee typed. New ones have none.
//
//   submit()  devotee           -> status 'pending'  (awaiting verification)
//   review()  admin, 'verify'   -> status 'paid'     (verified)
//   review()  admin, 'reject'   -> status 'rejected' (with a reason)
//
// This module is the only writer of donations.status. The routes in
// payments/routes.js and admin/routes.js are thin wrappers around it.

/* --------------------------------- Limits -------------------------------- */

/** Same shape the frontend accepts; this check is the authoritative one. */
export const AMOUNT_RE = /^\d{1,7}(\.\d{1,2})?$/;

/** Rs 1. */
export const MIN_PAISE = 100;

/**
 * Rs 1,00,000. Most banks cap a person-to-person UPI payment near this, and the
 * money lands in a personal UPI ID. A larger amount would only fail inside the
 * devotee's UPI app.
 */
export const MAX_PAISE = 10_000_000;

export const MAX_REASON_LENGTH = 300;

/** Rows per page in the admin list. */
export const PAGE_SIZE = 25;

/** Upper bound on one CSV export, so a mistaken "all time" export cannot run away. */
export const EXPORT_MAX_ROWS = 10_000;

/** Which statuses each review action may start from. */
export const REVIEWABLE_FROM = {
    verify: ['pending', 'rejected'],
    reject: ['pending', 'paid'],
};

/** Admin list tabs and the statuses each one shows. `null` means no filter. */
export const LIST_STATUSES = {
    pending: ['pending'],
    paid: ['paid'],
    rejected: ['rejected'],
    all: null,
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** India has no daylight saving, so a fixed offset is exact. */
const IST_OFFSET_MS = 330 * 60_000;

const ROW_COLUMNS = [
    'id', 'user_id', 'amount', 'amount_paise', 'currency', 'status', 'payment_channel',
    'utr_number', 'transaction_id', 'created_at', 'paid_at', 'reviewed_by', 'reviewed_at',
    'rejection_reason', 'receipt_number',
].join(', ');

/**
 * Printed on every receipt. Deliberately only the name and the address: the
 * receipt makes no claim about registration or tax status.
 */
export const TEMPLE_NAME = 'Sri Ballamanja Temple';
export const TEMPLE_ADDRESS = 'Ballamanja, Belthangady Taluk, Dakshina Kannada District, Karnataka - 574214, India';

/* ------------------------------ Pure helpers ------------------------------ */

/**
 * @param {unknown} raw  What the devotee typed, e.g. "500" or "501.50".
 * @returns {{ ok: true, paise: number } | { ok: false, code: string }}
 */
export function parseAmountPaise(raw) {
    const text = String(raw ?? '').trim();
    if (!AMOUNT_RE.test(text)) return { ok: false, code: 'invalid_amount' };
    const paise = Math.round(Number(text) * 100);
    if (paise < MIN_PAISE || paise > MAX_PAISE) return { ok: false, code: 'amount_out_of_range' };
    return { ok: true, paise };
}

/**
 * supabase-js puts the violated constraint's name in `message`, `details` or
 * `hint` depending on the PostgREST version, so all three are searched.
 */
export function isUniqueViolation(error, constraintName) {
    if (!error || error.code !== '23505') return false;
    const haystack = [error.message, error.details, error.hint].filter(Boolean).join(' ');
    return haystack.includes(constraintName);
}

/** Start of the current calendar month in India, as an ISO instant. */
export function istMonthStartIso(nowMs) {
    const ist = new Date(nowMs + IST_OFFSET_MS);
    return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_OFFSET_MS).toISOString();
}

/**
 * 'YYYY-MM-DD' -> the instant that day starts in India, or null if it is not a
 * real calendar date.
 */
export function istDayStartIso(text) {
    const match = DATE_RE.exec(String(text ?? ''));
    if (!match) return null;
    const [, y, m, d] = match.map(Number);
    const utc = Date.UTC(y, m - 1, d);
    const check = new Date(utc);
    // Rejects 2026-02-30, which Date.UTC would quietly roll into March.
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return null;
    return new Date(utc - IST_OFFSET_MS).toISOString();
}

/** ISO instant -> 'DD-MM-YYYY HH:mm' in India time. */
export function formatIst(iso) {
    if (!iso) return '';
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) return '';
    const t = new Date(ms + IST_OFFSET_MS).toISOString(); // YYYY-MM-DDTHH:mm...
    return `${t.slice(8, 10)}-${t.slice(5, 7)}-${t.slice(0, 4)} ${t.slice(11, 16)}`;
}

/**
 * Inclusive date range from the admin filters, as [gte, lt) instants.
 * Either end may be blank.
 */
export function parseDateRange(from, to) {
    const range = { ok: true, gte: null, lt: null };
    if (from) {
        range.gte = istDayStartIso(from);
        if (!range.gte) return { ok: false, code: 'invalid_date' };
    }
    if (to) {
        const start = istDayStartIso(to);
        if (!start) return { ok: false, code: 'invalid_date' };
        range.lt = new Date(Date.parse(start) + 24 * 60 * 60_000).toISOString();
    }
    if (range.gte && range.lt && range.gte >= range.lt) return { ok: false, code: 'invalid_date' };
    return range;
}

/**
 * The admin search box: a number searches devotees' mobile numbers (and the
 * UTRs of older donations); anything else searches devotee names and emails.
 *
 * Both forms are interpolated into a PostgREST `or=(...)` filter. The number is
 * digits only, and the text keeps only letters, digits, spaces and the
 * characters an email needs. With no quotes, commas or parentheses left, neither
 * can close the quoted value or add a filter of its own.
 *
 * @returns {{ kind: 'none' } | { kind: 'number', value: string } | { kind: 'text', value: string }}
 */
export function parseSearch(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return { kind: 'none' };
    // "+91 98765-43210" -> "919876543210"
    const digits = text.replace(/[\s+-]/g, '');
    if (/^\d{3,12}$/.test(digits)) return { kind: 'number', value: digits };
    // \p{M} keeps the vowel signs Kannada (and every other Indic script) is written with.
    const cleaned = text.replace(/[^\p{L}\p{M}\p{N} @._-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 64);
    return cleaned.length >= 2 ? { kind: 'text', value: cleaned } : { kind: 'none' };
}

/** Rupees with Indian digit grouping: 150000 paise -> "1,500.00". */
export function formatRupees(paise) {
    return (Number(paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const ONES = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
    'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

/** 0-99 in words. */
function twoDigitWords(n) {
    if (n < 20) return ONES[n];
    return `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`;
}

/** A whole number in words, with Indian grouping (thousand, lakh, crore). */
function integerWords(n) {
    if (n === 0) return 'Zero';
    const parts = [];
    const crore = Math.floor(n / 10_000_000);
    const lakh = Math.floor((n % 10_000_000) / 100_000);
    const thousand = Math.floor((n % 100_000) / 1000);
    const hundred = Math.floor((n % 1000) / 100);
    const rest = n % 100;
    if (crore) parts.push(`${integerWords(crore)} Crore`);
    if (lakh) parts.push(`${twoDigitWords(lakh)} Lakh`);
    if (thousand) parts.push(`${twoDigitWords(thousand)} Thousand`);
    if (hundred) parts.push(`${ONES[hundred]} Hundred`);
    if (rest) parts.push(twoDigitWords(rest));
    return parts.join(' ');
}

/** 150050 paise -> "Rupees One Thousand Five Hundred and Fifty Paise Only". */
export function amountInWords(paise) {
    const total = Math.round(Number(paise));
    const rupees = Math.floor(total / 100);
    const p = total % 100;
    const rupeePart = `Rupees ${integerWords(rupees)}`;
    return p ? `${rupeePart} and ${twoDigitWords(p)} Paise Only` : `${rupeePart} Only`;
}

/** Escapes text for HTML. A devotee chooses their own name, so it is untrusted. */
function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** ISO instant -> 'DD-MM-YYYY' in India time. */
function formatIstDate(iso) {
    return formatIst(iso).slice(0, 10);
}

/**
 * The labelled lines of a receipt, shared by the email and the PDF so the two
 * can never disagree. Blank lines are dropped.
 *
 * @param {{ name?: string | null, amountPaise: number, utr?: string | null, receiptNumber: string,
 *           paidAt?: string | null, submittedAt?: string | null }} input  utr: older donations only.
 * @returns {Array<[string, string]>}
 */
export function receiptFields({ name, amountPaise, utr, receiptNumber, paidAt, submittedAt }) {
    return [
        ['Receipt number', receiptNumber],
        ['Receipt date', formatIstDate(paidAt)],
        ['Received from', name || 'Devotee'],
        ['Amount', `Rs. ${formatRupees(amountPaise)}`],
        ['Amount in words', amountInWords(amountPaise)],
        ['Payment mode', 'UPI'],
        ['UPI reference', utr],
        ['Payment submitted', formatIst(submittedAt) ? `${formatIst(submittedAt)} IST` : ''],
    ].filter(([, value]) => value);
}

/** "SBT/2026-27/00001" -> "Receipt-SBT-2026-27-00001.pdf" */
export function receiptFilename(receiptNumber) {
    return `Receipt-${String(receiptNumber ?? '').replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`;
}

/**
 * The donation receipt, as plain text and as HTML. It states what was received
 * and nothing more: no registration, tax-exemption or 80G wording.
 */
function buildReceipt({ greeting, name, amountPaise, utr, receiptNumber, paidAt, submittedAt, historyUrl, pdfAttached }) {
    const rows = receiptFields({ name, amountPaise, utr, receiptNumber, paidAt, submittedAt });

    const text =
        `${greeting}\n\n` +
        `Thank you for your donation. The temple office has verified your payment. Your receipt is below` +
        `${pdfAttached ? ' and attached as a PDF' : ''}.\n\n` +
        `DONATION RECEIPT\n${TEMPLE_NAME}\n${TEMPLE_ADDRESS}\n\n` +
        rows.map(([label, value]) => `${label}: ${value}`).join('\n') +
        `\n\nYou can see all your donations here: ${historyUrl}\n\n` +
        `Blessings,\n${TEMPLE_NAME}`;

    const htmlRows = rows.map(([label, value]) =>
        `<tr><td style="padding:8px 12px;color:#6b7280;border-bottom:1px solid #f3e8d8;white-space:nowrap;">${escapeHtml(label)}</td>` +
        `<td style="padding:8px 12px;color:#111827;border-bottom:1px solid #f3e8d8;font-weight:600;">${escapeHtml(value)}</td></tr>`,
    ).join('');

    const html =
        `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#374151;">` +
        `<p style="font-size:16px;">${escapeHtml(greeting)}</p>` +
        `<p>Thank you for your donation. The temple office has verified your payment. Your receipt is below${pdfAttached ? ' and attached as a PDF' : ''}.</p>` +
        `<div style="border:1px solid #fed7aa;border-radius:12px;overflow:hidden;margin:20px 0;">` +
        `<div style="background:#ea580c;color:#ffffff;padding:16px 20px;">` +
        `<div style="font-size:12px;letter-spacing:2px;text-transform:uppercase;opacity:.85;">Donation Receipt</div>` +
        `<div style="font-size:20px;font-weight:700;margin-top:4px;">${escapeHtml(TEMPLE_NAME)}</div>` +
        `<div style="font-size:12px;margin-top:4px;opacity:.9;">${escapeHtml(TEMPLE_ADDRESS)}</div>` +
        `</div>` +
        `<table style="width:100%;border-collapse:collapse;font-size:14px;">${htmlRows}</table>` +
        `</div>` +
        `<p><a href="${escapeHtml(historyUrl)}" style="color:#ea580c;">See all your donations</a></p>` +
        `<p style="color:#6b7280;">Blessings,<br>${escapeHtml(TEMPLE_NAME)}</p>` +
        `</div>`;

    return { text, html };
}

/**
 * The email a devotee gets when their donation is verified or rejected. A
 * verified donation with a receipt number gets the full receipt.
 *
 * @param {{ action: 'verify' | 'reject', name?: string, amountPaise: number, utr?: string | null,
 *           reason?: string | null, frontendUrl?: string, receiptNumber?: string | null,
 *           paidAt?: string | null, submittedAt?: string | null, pdfAttached?: boolean }} input
 */
export function buildReviewEmail({
    action, name, amountPaise, utr, reason, frontendUrl, receiptNumber, paidAt, submittedAt, pdfAttached = false,
}) {
    const greeting = `Namaste ${name || 'Devotee'},`;
    const amount = `Rs. ${formatRupees(amountPaise)}`;
    // Only donations submitted before the UTR was dropped have one.
    const reference = utr ? ` (UPI reference ${utr})` : '';
    const historyUrl = `${String(frontendUrl ?? '').replace(/\/+$/, '')}/history`;

    if (action === 'verify') {
        if (receiptNumber) {
            return {
                subject: 'Your donation has been received',
                ...buildReceipt({
                    greeting, name, amountPaise, utr, receiptNumber, paidAt, submittedAt, historyUrl, pdfAttached,
                }),
            };
        }
        // Only before the receipt migration is applied.
        return {
            subject: 'Your donation has been received',
            text:
                `${greeting}\n\n` +
                `The temple office has verified your donation of ${amount}${reference}. ` +
                `Thank you for your support.\n\n` +
                `You can see all your donations here: ${historyUrl}\n\n` +
                `Blessings,\nTemple Management`,
        };
    }

    return {
        subject: 'We could not verify your donation',
        text:
            `${greeting}\n\n` +
            `The temple office could not match your donation of ${amount}${reference} ` +
            `with a payment in the temple's account.\n\n` +
            `Reason: ${reason}\n\n` +
            `If money left your account, please reply with a screenshot of the payment from your ` +
            `UPI app so the office can find it.\n\n` +
            `Your donations: ${historyUrl}\n\n` +
            `Blessings,\nTemple Management`,
    };
}

/**
 * One CSV cell. Quotes every value, and defuses spreadsheet formulas: a devotee
 * can put "=HYPERLINK(...)" in their own name, and Excel would run it.
 */
function csvCell(value) {
    let text = value == null ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
}

const STATUS_LABELS = {
    pending: 'Awaiting verification',
    paid: 'Verified',
    rejected: 'Rejected',
    refunded: 'Refunded',
    failed: 'Failed',
    created: 'Not completed',
};

/** Admin list rows -> a CSV document for the temple's accounts. */
export function toCsv(items) {
    const header = [
        'Submitted (IST)', 'Devotee', 'Email', 'Phone', 'Amount (INR)', 'UPI reference',
        'Status', 'Reviewed (IST)', 'Reviewed by', 'Rejection reason', 'Channel',
    ];
    const lines = [header.map(csvCell).join(',')];
    for (const row of items) {
        const paise = row.amount_paise ?? Math.round(Number(row.amount) * 100);
        lines.push([
            formatIst(row.created_at),
            row.devotee?.name ?? '',
            row.devotee?.email ?? '',
            row.devotee?.phone ?? '',
            (paise / 100).toFixed(2),
            row.utr_number ?? row.transaction_id ?? '',
            STATUS_LABELS[row.status] ?? row.status,
            formatIst(row.reviewed_at),
            row.reviewer?.name ?? '',
            row.rejection_reason ?? '',
            row.payment_channel === 'manual_upi' ? 'UPI (manual)' : 'Razorpay',
        ].map(csvCell).join(','));
    }
    // BOM so Excel opens the file as UTF-8 and Kannada names survive.
    return `﻿${lines.join('\r\n')}\r\n`;
}

/* --------------------------------- Service -------------------------------- */

/**
 * @param {object} deps
 * @param {import('@supabase/supabase-js').SupabaseClient} deps.supabaseAdmin  Service-role client.
 * @param {() => number} [deps.now]
 */
export function createDonationService({ supabaseAdmin, now = () => Date.now() }) {
    /**
     * Record a devotee's donation as awaiting verification.
     *
     * @param {{ userId: string, amount: unknown }} input  userId MUST come from the
     *   verified token, never from the request body.
     */
    async function submit({ userId, amount }) {
        const parsed = parseAmountPaise(amount);
        if (!parsed.ok) return parsed;

        const { data, error } = await supabaseAdmin
            .from('donations')
            .insert({
                user_id: userId,
                amount: parsed.paise / 100,
                amount_paise: parsed.paise,
                currency: 'INR',
                payment_channel: 'manual_upi',
                method: 'upi',
                status: 'pending',
                notes: 'UPI donation',
            })
            .select(ROW_COLUMNS)
            .single();

        if (error) throw error;

        return { ok: true, donation: data };
    }

    /**
     * Verify or reject a manual donation.
     *
     * The status guard lives in the UPDATE's WHERE clause, so two admins acting on
     * the same row at once cannot both win, and nothing can flip a Razorpay row.
     * Repeating the action that already happened (a double click) succeeds with
     * `unchanged: true`, which callers use to avoid emailing the devotee twice.
     *
     * @param {{ donationId: string, adminId: string, action: 'verify' | 'reject', reason?: unknown }} input
     */
    async function review({ donationId, adminId, action, reason }) {
        const allowedFrom = REVIEWABLE_FROM[action];
        if (!allowedFrom) return { ok: false, code: 'invalid_action' };
        if (!UUID_RE.test(String(donationId ?? ''))) return { ok: false, code: 'not_found' };

        const at = new Date(now()).toISOString();
        let patch;

        if (action === 'verify') {
            patch = { status: 'paid', paid_at: at, reviewed_by: adminId, reviewed_at: at, rejection_reason: null };
        } else {
            const text = String(reason ?? '').trim();
            if (!text) return { ok: false, code: 'reason_required' };
            if (text.length > MAX_REASON_LENGTH) return { ok: false, code: 'reason_too_long' };
            patch = { status: 'rejected', paid_at: null, reviewed_by: adminId, reviewed_at: at, rejection_reason: text };
        }

        const { data, error } = await supabaseAdmin
            .from('donations')
            .update(patch)
            .eq('id', donationId)
            .eq('payment_channel', 'manual_upi')
            .in('status', allowedFrom)
            .select(ROW_COLUMNS)
            .maybeSingle();

        if (error) {
            // Verifying an older, rejected row whose UTR another live row has since claimed.
            if (isUniqueViolation(error, 'donations_utr_active_key')) return { ok: false, code: 'utr_in_use' };
            throw error;
        }
        if (data) return { ok: true, donation: data, unchanged: false };

        // Nothing matched. Work out why, so the admin sees a useful message.
        const { data: current, error: readErr } = await supabaseAdmin
            .from('donations')
            .select(ROW_COLUMNS)
            .eq('id', donationId)
            .maybeSingle();

        if (readErr) throw readErr;
        if (!current) return { ok: false, code: 'not_found' };
        if (current.payment_channel !== 'manual_upi') return { ok: false, code: 'not_reviewable' };

        const target = action === 'verify' ? 'paid' : 'rejected';
        if (current.status === target) return { ok: true, donation: current, unchanged: true };

        return { ok: false, code: 'invalid_state', status: current.status };
    }

    /** Looks up devotees (and reviewers) for a page of donations in one query. */
    async function attachPeople(rows) {
        const ids = [...new Set(rows.flatMap((r) => [r.user_id, r.reviewed_by]).filter(Boolean))];
        if (!ids.length) return rows.map((r) => ({ ...r, devotee: null, reviewer: null }));

        const { data, error } = await supabaseAdmin
            .from('profiles')
            .select('id, name, email, phone')
            .in('id', ids);

        if (error) throw error;
        const byId = new Map((data ?? []).map((p) => [p.id, p]));

        return rows.map((r) => {
            const devotee = byId.get(r.user_id);
            const reviewer = r.reviewed_by ? byId.get(r.reviewed_by) : null;
            return {
                ...r,
                devotee: devotee ? { name: devotee.name, email: devotee.email, phone: devotee.phone ?? null } : null,
                reviewer: reviewer ? { name: reviewer.name } : null,
            };
        });
    }

    /**
     * Resolve the filters shared by the list and the export.
     * @returns {Promise<{ ok: false, code: string } | { ok: true, empty: boolean, apply: (q: any) => any, ascending: boolean }>}
     */
    async function resolveFilters({ status = 'pending', q = '', from = '', to = '' }) {
        if (!Object.prototype.hasOwnProperty.call(LIST_STATUSES, status)) return { ok: false, code: 'invalid_status' };
        const statuses = LIST_STATUSES[status];

        const range = parseDateRange(from, to);
        if (!range.ok) return range;

        const search = parseSearch(q);
        let userIds = null;
        let phoneUserIds = null;

        if (search.kind === 'text') {
            // Two plain queries rather than one embedded join filter: both FKs from
            // donations to profiles (user_id, reviewed_by) make an embed ambiguous.
            const pattern = `"%${search.value}%"`;
            const { data, error } = await supabaseAdmin
                .from('profiles')
                .select('id')
                .or(`name.ilike.${pattern},email.ilike.${pattern}`)
                .limit(500);
            if (error) throw error;
            userIds = (data ?? []).map((p) => p.id);
            if (!userIds.length) return { ok: true, empty: true, apply: (x) => x, ascending: false };
        }

        if (search.kind === 'number') {
            // Mobile numbers are stored as typed at sign-up, normally 10 digits, so
            // the last 10 digits of "919876543210" still find "9876543210".
            const { data, error } = await supabaseAdmin
                .from('profiles')
                .select('id')
                .like('phone', `%${search.value.slice(-10)}%`)
                .limit(500);
            if (error) throw error;
            phoneUserIds = (data ?? []).map((p) => p.id);
        }

        const apply = (query) => {
            let next = query;
            if (statuses) next = next.in('status', statuses);
            if (range.gte) next = next.gte('created_at', range.gte);
            if (range.lt) next = next.lt('created_at', range.lt);
            if (search.kind === 'number') {
                // Older donations also match on the UTR the devotee typed.
                const utrPrefix = `${search.value}%`;
                next = phoneUserIds.length
                    ? next.or(`utr_number.like.${utrPrefix},user_id.in.(${phoneUserIds.join(',')})`)
                    : next.like('utr_number', utrPrefix);
            }
            if (userIds) next = next.in('user_id', userIds);
            return next;
        };

        // The pending queue is worked oldest first; everything else reads newest first.
        return { ok: true, empty: false, apply, ascending: status === 'pending' };
    }

    /**
     * One page of the admin list.
     * @param {{ status?: string, q?: string, from?: string, to?: string, page?: number }} filters
     */
    async function list(filters = {}) {
        const page = Math.max(1, Math.min(10_000, Number.parseInt(filters.page, 10) || 1));
        const resolved = await resolveFilters(filters);
        if (!resolved.ok) return resolved;
        if (resolved.empty) return { ok: true, items: [], total: 0, page, pageSize: PAGE_SIZE };

        const offset = (page - 1) * PAGE_SIZE;
        const { data, error, count } = await resolved
            .apply(supabaseAdmin.from('donations').select(ROW_COLUMNS, { count: 'exact' }))
            .order('created_at', { ascending: resolved.ascending })
            .range(offset, offset + PAGE_SIZE - 1);

        if (error) throw error;
        const items = await attachPeople(data ?? []);
        return { ok: true, items, total: count ?? items.length, page, pageSize: PAGE_SIZE };
    }

    /**
     * Every row matching the filters, oldest first, for the CSV export. Pages in
     * chunks of 1,000 because PostgREST caps a single response there.
     */
    async function exportRows(filters = {}) {
        const resolved = await resolveFilters(filters);
        if (!resolved.ok) return resolved;
        if (resolved.empty) return { ok: true, items: [], truncated: false };

        const chunk = 1000;
        const rows = [];
        for (let offset = 0; offset < EXPORT_MAX_ROWS; offset += chunk) {
            const { data, error } = await resolved
                .apply(supabaseAdmin.from('donations').select(ROW_COLUMNS))
                .order('created_at', { ascending: true })
                .range(offset, offset + chunk - 1);
            if (error) throw error;
            rows.push(...(data ?? []));
            if (!data || data.length < chunk) {
                return { ok: true, items: await attachPeople(rows), truncated: false };
            }
        }
        return { ok: true, items: await attachPeople(rows), truncated: true };
    }

    /** Totals for the admin dashboard's summary cards. */
    async function summary() {
        const { data, error } = await supabaseAdmin.rpc('admin_donation_stats', {
            p_month_start: istMonthStartIso(now()),
        });
        if (error) throw error;
        const row = (Array.isArray(data) ? data[0] : data) ?? {};
        return {
            pending: { count: Number(row.pending_count ?? 0), amount_paise: Number(row.pending_paise ?? 0) },
            this_month: { count: Number(row.month_count ?? 0), amount_paise: Number(row.month_paise ?? 0) },
            all_time: { count: Number(row.total_count ?? 0), amount_paise: Number(row.total_paise ?? 0) },
        };
    }

    /** The devotee's name and email, for the review email. */
    async function loadDevotee(userId) {
        const { data, error } = await supabaseAdmin
            .from('profiles')
            .select('name, email')
            .eq('id', userId)
            .maybeSingle();
        if (error) throw error;
        return data ?? null;
    }

    /**
     * A devotee's own receipt: the donation must belong to them, be verified
     * and carry a receipt number. Anything else looks like "not found", so the
     * endpoint never confirms that someone else's donation id exists.
     *
     * @param {{ donationId: string, userId: string }} input  userId MUST come from the verified token.
     */
    async function getReceipt({ donationId, userId }) {
        if (!UUID_RE.test(String(donationId ?? ''))) return { ok: false, code: 'not_found' };

        const { data, error } = await supabaseAdmin
            .from('donations')
            .select(ROW_COLUMNS)
            .eq('id', donationId)
            .eq('user_id', userId)
            .eq('status', 'paid')
            .not('receipt_number', 'is', null)
            .maybeSingle();

        if (error) throw error;
        if (!data) return { ok: false, code: 'not_found' };

        const devotee = await loadDevotee(userId);
        return { ok: true, donation: data, devotee };
    }

    return { submit, review, list, exportRows, summary, loadDevotee, getReceipt };
}

export default createDonationService;
