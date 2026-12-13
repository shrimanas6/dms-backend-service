// Paying the temple's own UPI ID.
//
// There is no payment gateway: the page shows a standard UPI QR / app link for
// the temple's UPI ID, the devotee pays from their own UPI app and taps "I have
// paid". The temple office then matches the payment by name, mobile number and
// amount before verifying it.

/** name@handle. Checked so a typo in the env var fails visibly, not inside a UPI app. */
const VPA_RE = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z0-9]{2,64}$/;

export const UPI_VPA = (import.meta.env.VITE_UPI_VPA ?? '').trim();
export const UPI_PAYEE_NAME = (import.meta.env.VITE_UPI_PAYEE_NAME ?? '').trim();

/** False when VITE_UPI_VPA is missing or malformed; the donate screen then says so. */
export const isUpiConfigured = VPA_RE.test(UPI_VPA);

/** Same rules the backend enforces in backend/server/payments/donations.js. */
export const AMOUNT_RE = /^\d{1,7}(\.\d{1,2})?$/;
export const MIN_RUPEES = 1;
/** Most banks cap a person-to-person UPI payment near ₹1 lakh. */
export const MAX_RUPEES = 100000;

/**
 * A note the temple sees next to the payment in its UPI app or bank statement,
 * which helps the office match it. ASCII only: some UPI apps mangle other scripts.
 */
export function paymentNote(name: string | null | undefined): string {
    const ascii = String(name ?? '').replace(/[^A-Za-z0-9 .]/g, '').replace(/\s+/g, ' ').trim();
    return (ascii ? `Donation ${ascii}` : 'Temple donation').slice(0, 40);
}

/**
 * The standard UPI deep link (NPCI "upi://pay"). Encodes the payee, the amount
 * and a note; every UPI app understands it, both as a link and inside a QR code.
 *
 * Built by hand rather than with URLSearchParams, which writes spaces as "+":
 * several UPI apps then show the payee as "Sri+Temple".
 */
export function buildUpiUri({ amount, note }: { amount: string; note: string }): string {
    const parts = [
        `pa=${UPI_VPA}`, // validated by VPA_RE, so safe unencoded; some apps reject %40
        UPI_PAYEE_NAME ? `pn=${encodeURIComponent(UPI_PAYEE_NAME)}` : null,
        `am=${Number(amount).toFixed(2)}`,
        'cu=INR',
        note ? `tn=${encodeURIComponent(note)}` : null,
    ].filter(Boolean);
    return `upi://pay?${parts.join('&')}`;
}

export interface Platform {
    isIOS: boolean;
    isAndroid: boolean;
    /** Instagram / Facebook in-app browsers, which block upi:// links outright. */
    isInApp: boolean;
}

/**
 * Only Android reliably hands a upi:// link to the devotee's choice of UPI app.
 * iOS has no system-wide upi:// handler, and when the link fails Safari shows
 * "address is invalid" with no event the page can catch - so iOS gets the QR
 * code and the UPI ID to copy instead.
 */
export function detectPlatform(): Platform {
    if (typeof navigator === 'undefined') return { isIOS: false, isAndroid: false, isInApp: false };
    const ua = navigator.userAgent || '';
    const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/.test(ua);
    const isInApp = /FBAN|FBAV|FB_IAB|Instagram|Line\//.test(ua);
    return { isIOS, isAndroid, isInApp };
}

/** 50100 -> "501.00", with Indian digit grouping. */
export function formatRupees(paise: number): string {
    return (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
