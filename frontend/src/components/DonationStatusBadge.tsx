import { CheckCircle, Clock, RotateCcw, XCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DonationStatus } from '../lib/api';

const STYLES: Record<string, { className: string; icon: typeof Clock; label: string }> = {
    pending: { className: 'bg-amber-50 text-amber-700 border-amber-200', icon: Clock, label: 'statusPending' },
    paid: { className: 'bg-green-50 text-green-700 border-green-200', icon: CheckCircle, label: 'statusVerified' },
    rejected: { className: 'bg-red-50 text-red-700 border-red-200', icon: XCircle, label: 'statusRejected' },
    refunded: { className: 'bg-gray-100 text-gray-600 border-gray-200', icon: RotateCcw, label: 'statusRefunded' },
    // Abandoned or failed Razorpay attempts; only the admin "All" tab shows these.
    created: { className: 'bg-gray-100 text-gray-500 border-gray-200', icon: Clock, label: 'statusNotCompleted' },
    failed: { className: 'bg-red-50 text-red-600 border-red-200', icon: XCircle, label: 'statusFailed' },
};

/** "Awaiting verification" / "Verified" / "Rejected" / "Refunded". */
export function DonationStatusBadge({ status }: { status: DonationStatus | string }) {
    const { t } = useTranslation();
    const style = STYLES[status];
    if (!style) return null;
    const Icon = style.icon;
    return (
        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-xs font-semibold whitespace-nowrap ${style.className}`}>
            <Icon className="w-3.5 h-3.5" />
            {t(style.label)}
        </span>
    );
}
