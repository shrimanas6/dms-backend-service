// API Configuration
// Uses environment variable in production, falls back to localhost in development
import { supabase } from './supabase';

export const API_URL = import.meta.env.VITE_API_URL || 'http://127.0.0.1:3055';

/**
 * Thrown for any non-2xx response. Carries the HTTP status, the server's
 * message, and - where the server sent one - a machine-readable error code.
 *
 * Two error body shapes exist in this backend and both are handled:
 *   { "error": "human readable string" }          - the payment endpoints
 *   { "error": { "code": "rate_limited", ... } }  - the notification endpoints
 */
export class ApiError extends Error {
    status: number;
    /** Machine-readable code from `{ error: { code } }`, when present. */
    code: string | null;
    /** Extra fields the server attached alongside `code` (e.g. `reason`). */
    details: Record<string, unknown> | null;

    constructor(
        message: string,
        status: number,
        code: string | null = null,
        details: Record<string, unknown> | null = null,
    ) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

/** Turns an error code into something a devotee can act on. */
const ERROR_MESSAGES: Record<string, string> = {
    unauthenticated: 'Your session has expired. Please sign in again.',
    rate_limited: 'Too many requests. Please wait a minute and try again.',
    no_deliverable_channel: 'We have no way to reach you. Add a phone number or email in Settings.',
    channel_not_deliverable: 'That channel is not available for your account right now.',
    send_failed: 'The message could not be delivered. Please try again shortly.',
    notifications_unavailable: 'Notifications are not configured on the server.',
    internal_error: 'Something went wrong on our side. Please try again.',
    invalid_amount: 'Enter a valid amount.',
    amount_out_of_range: 'The amount must be between ₹1 and ₹1,00,000.',
    forbidden: 'This account does not have admin access.',
    not_found: 'That donation was not found.',
    invalid_state: 'This donation has changed since you loaded it. Refresh and try again.',
    not_reviewable: 'Only UPI donations can be verified or rejected here.',
    utr_in_use: 'Another donation already uses this UPI reference number.',
    reason_required: 'Enter a reason the devotee will see.',
    reason_too_long: 'Keep the reason under 300 characters.',
    invalid_date: 'Check the date range.',
    invalid_status: 'Unknown donation status.',
    invalid_temple_name: 'Use 2 to 80 characters for the temple name.',
};

interface RequestOptions {
    /** Attach the caller's Supabase access token as a Bearer header. */
    auth?: boolean;
    /** Defaults to POST. GET sends no body. */
    method?: 'GET' | 'POST';
}

/**
 * getSession() transparently refreshes an expiring token, so a user who left the
 * donate modal or the admin page open for an hour still sends a valid bearer.
 */
async function authHeaders(): Promise<Record<string, string>> {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new ApiError('You are not signed in', 401, 'unauthenticated');
    return { Authorization: `Bearer ${token}` };
}

async function request<T>(path: string, body: unknown, options: RequestOptions = {}): Promise<T> {
    const method = options.method ?? 'POST';
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(options.auth ? await authHeaders() : {}),
    };

    const response = await fetch(`${API_URL}${path}`, {
        method,
        headers,
        ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
    });

    // Read as text first: error responses are not always JSON.
    const text = await response.text();
    let parsed: unknown = null;
    try {
        parsed = text ? JSON.parse(text) : null;
    } catch {
        /* leave parsed as null */
    }

    if (!response.ok) {
        const err =
            parsed && typeof parsed === 'object' && 'error' in parsed
                ? (parsed as { error: unknown }).error
                : null;

        // Shape 1: { error: "human readable string" }
        if (typeof err === 'string') {
            throw new ApiError(err || `Request failed (${response.status})`, response.status);
        }

        // Shape 2: { error: { code, ...details } }
        if (err && typeof err === 'object') {
            const { code, ...details } = err as { code?: string } & Record<string, unknown>;
            const message =
                (code && ERROR_MESSAGES[code]) ||
                (code ? `Request failed (${code})` : `Request failed (${response.status})`);
            throw new ApiError(message, response.status, code ?? null, details);
        }

        throw new ApiError(text || `Request failed (${response.status})`, response.status);
    }

    return parsed as T;
}

/**
 * Donation statuses. For manual UPI donations:
 *   pending  - submitted by the devotee, awaiting verification by the temple office
 *   paid     - verified against the temple's bank records
 *   rejected - could not be verified; `rejection_reason` says why
 * created / failed / refunded only appear on donations from the old Razorpay flow.
 */
export type DonationStatus = 'created' | 'pending' | 'paid' | 'failed' | 'refunded' | 'rejected';

/** What POST /api/donations returns to the devotee. */
export interface SubmittedDonation {
    id: string;
    status: DonationStatus;
    /** Paise. */
    amount_paise: number;
    currency: string;
    created_at: string;
}

export type AdminTab = 'pending' | 'paid' | 'rejected' | 'all';

export interface AdminFilters {
    status: AdminTab;
    /** A number searches mobile numbers (and older donations' UTRs); anything else searches names and emails. */
    q?: string;
    /** YYYY-MM-DD, India time, inclusive. */
    from?: string;
    to?: string;
    page?: number;
}

export interface AdminDonation {
    id: string;
    user_id: string;
    amount: number;
    amount_paise: number | null;
    currency: string;
    status: DonationStatus;
    payment_channel: 'manual_upi' | 'razorpay';
    /** Only on donations submitted before devotees stopped entering the UTR. */
    utr_number: string | null;
    /** The Razorpay payment id on older donations; null on manual UPI ones. */
    transaction_id: string | null;
    created_at: string;
    paid_at: string | null;
    reviewed_by: string | null;
    reviewed_at: string | null;
    rejection_reason: string | null;
    receipt_number: string | null;
    devotee: { name: string; email: string; phone: string | null } | null;
    reviewer: { name: string } | null;
}

export interface AdminDonationPage {
    items: AdminDonation[];
    total: number;
    page: number;
    pageSize: number;
}

interface CountAndAmount {
    count: number;
    /** Paise. */
    amount_paise: number;
}

export interface AdminSummary {
    pending: CountAndAmount;
    this_month: CountAndAmount;
    all_time: CountAndAmount;
}

export interface ReviewResponse {
    donation: AdminDonation;
    /** True when the donation was already in the requested state (a repeated click). */
    unchanged: boolean;
}

/** What POST /api/admin/settings saved. */
export interface SavedSiteSettings {
    temple_name_en: string;
    temple_name_kn: string | null;
    updated_at: string;
}

function adminQuery(filters: Partial<AdminFilters>): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) {
        if (value !== undefined && value !== null && String(value).trim() !== '') {
            params.set(key, String(value).trim());
        }
    }
    const text = params.toString();
    return text ? `?${text}` : '';
}

/**
 * Downloads the admin CSV export. Needs the bearer header, so it cannot be a
 * plain link; the caller saves the returned blob.
 */
async function downloadExport(filters: Partial<AdminFilters>) {
    const headers = await authHeaders();
    const response = await fetch(`${API_URL}/api/admin/donations/export${adminQuery(filters)}`, { headers });

    if (!response.ok) {
        const text = await response.text();
        let code: string | null = null;
        try {
            code = (JSON.parse(text) as { error?: { code?: string } }).error?.code ?? null;
        } catch {
            /* not JSON */
        }
        throw new ApiError((code && ERROR_MESSAGES[code]) || `Export failed (${response.status})`, response.status, code);
    }

    const disposition = response.headers.get('Content-Disposition') ?? '';
    const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'donations.csv';
    return {
        blob: await response.blob(),
        filename,
        truncated: response.headers.get('X-Export-Truncated') === 'true',
    };
}

/**
 * Downloads the signed-in devotee's receipt PDF for one verified donation.
 * Needs the bearer header, so it cannot be a plain link; the caller saves the blob.
 */
async function downloadReceipt(donationId: string) {
    const headers = await authHeaders();
    const response = await fetch(`${API_URL}/api/donations/${encodeURIComponent(donationId)}/receipt`, { headers });

    if (!response.ok) {
        let code: string | null = null;
        try {
            code = ((await response.json()) as { error?: { code?: string } }).error?.code ?? null;
        } catch {
            /* not JSON */
        }
        throw new ApiError((code && ERROR_MESSAGES[code]) || `Download failed (${response.status})`, response.status, code);
    }

    const disposition = response.headers.get('Content-Disposition') ?? '';
    const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'receipt.pdf';
    return { blob: await response.blob(), filename };
}

/** Per-channel outcome returned by the notification endpoints. */
export type ChannelResult = 'sent' | 'skipped' | 'failed';

export interface NotificationResults {
    results?: { sms: ChannelResult; email: ChannelResult };
}

export interface TestSendResponse {
    success: boolean;
    channel: 'sms' | 'email';
    /** Which transport actually handled it, e.g. 'twilio' or 'resend'. */
    transport: string | null;
}

// API endpoints
export const api = {
    /**
     * Records a donation the devotee has ALREADY paid from their UPI app.
     *
     * It is saved as 'pending' and the temple office is alerted; it becomes
     * 'paid' only when an admin finds the payment in the temple's UPI app or
     * bank statement.
     */
    submitDonation: (data: { amount: string }) =>
        request<{ donation: SubmittedDonation }>('/api/donations', data, { auth: true }),

    /** 200 for an admin; 403 (ApiError code 'forbidden') for everyone else. */
    adminMe: () =>
        request<{ is_admin: true }>('/api/admin/me', null, { auth: true, method: 'GET' }),

    adminSummary: () =>
        request<AdminSummary>('/api/admin/summary', null, { auth: true, method: 'GET' }),

    adminListDonations: (filters: AdminFilters) =>
        request<AdminDonationPage>(`/api/admin/donations${adminQuery(filters)}`, null, { auth: true, method: 'GET' }),

    adminVerifyDonation: (id: string) =>
        request<ReviewResponse>(`/api/admin/donations/${encodeURIComponent(id)}/verify`, {}, { auth: true }),

    adminRejectDonation: (id: string, reason: string) =>
        request<ReviewResponse>(`/api/admin/donations/${encodeURIComponent(id)}/reject`, { reason }, { auth: true }),

    adminExportDonations: (filters: Partial<AdminFilters>) => downloadExport(filters),

    /**
     * Replaces the temple name shown in the header, footer, home page and
     * browser tab. A blank Kannada name shows the English one in Kannada too.
     * 400 (code 'invalid_temple_name', details.field) for a name outside 2-80 characters.
     */
    adminUpdateSiteSettings: (data: { temple_name_en: string; temple_name_kn: string }) =>
        request<{ settings: SavedSiteSettings }>('/api/admin/settings', data, { auth: true }),

    /** The devotee's own receipt PDF. 404 (code 'not_found') unless the donation is theirs and verified. */
    downloadReceipt: (donationId: string) => downloadReceipt(donationId),

    /**
     * Triggers the monthly reminder for the SIGNED-IN devotee.
     *
     * Takes no arguments on purpose: the backend resolves the recipient from the
     * bearer token and ignores any name/email/phone in the body, so passing them
     * would only be misleading. Returns the per-channel outcome.
     */
    sendReminder: () =>
        request<NotificationResults>('/api/send-reminder', {}, { auth: true }),

    /** Sends a test email to the signed-in devotee's own profile address. */
    testEmail: () =>
        request<TestSendResponse>('/api/test-email', {}, { auth: true }),

    /** Sends a test SMS to the signed-in devotee's own profile phone number. */
    testSMS: () =>
        request<TestSendResponse>('/api/test-sms', {}, { auth: true }),
};
