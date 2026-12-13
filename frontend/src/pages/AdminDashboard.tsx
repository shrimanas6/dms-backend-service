import { useCallback, useEffect, useState } from 'react';
import {
    CheckCircle, ChevronLeft, ChevronRight, Clock, Copy, Download, IndianRupee, Loader2, Mail, Phone,
    RefreshCw, Search, ShieldCheck, X, XCircle,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import dayjs from 'dayjs';
import { Layout } from '../components/Layout';
import { DonationStatusBadge } from '../components/DonationStatusBadge';
import { SiteSettingsCard } from '../components/SiteSettingsCard';
import { useToast } from '../contexts/ToastContext';
import {
    ApiError, api, type AdminDonation, type AdminDonationPage, type AdminSummary, type AdminTab,
} from '../lib/api';
import { formatRupees } from '../lib/upi';

const TABS: { key: AdminTab; label: string }[] = [
    { key: 'pending', label: 'statusPending' },
    { key: 'paid', label: 'statusVerified' },
    { key: 'rejected', label: 'statusRejected' },
    { key: 'all', label: 'tabAll' },
];

const QUICK_REASONS = ['reasonNotFound', 'reasonAmountMismatch', 'reasonDuplicate'];
const MAX_REASON_LENGTH = 300;

interface Filters {
    q: string;
    from: string;
    to: string;
}

const EMPTY_FILTERS: Filters = { q: '', from: '', to: '' };

type PendingAction = { kind: 'verify' | 'reject'; donation: AdminDonation } | null;

function paiseOf(d: AdminDonation): number {
    return d.amount_paise ?? Math.round(Number(d.amount) * 100);
}

/**
 * The temple office's verification queue.
 *
 * Each donation a devotee submits waits here as "awaiting verification". The
 * admin finds the payment in the temple's UPI app or bank statement by the
 * devotee's name, mobile number and amount, then verifies it (the devotee is
 * emailed and it counts towards totals) or rejects it with a reason the devotee
 * sees.
 */
export function AdminDashboard() {
    const { t } = useTranslation();
    const { showToast } = useToast();

    const [tab, setTab] = useState<AdminTab>('pending');
    const [draft, setDraft] = useState<Filters>(EMPTY_FILTERS);
    const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
    const [page, setPage] = useState(1);

    const [summary, setSummary] = useState<AdminSummary | null>(null);
    const [data, setData] = useState<AdminDonationPage | null>(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [exporting, setExporting] = useState(false);

    const [action, setAction] = useState<PendingAction>(null);
    const [reason, setReason] = useState('');
    const [acting, setActing] = useState(false);

    const errorMessage = useCallback(
        (err: unknown) => {
            if (err instanceof ApiError && err.code) return t(`apiError_${err.code}`, { defaultValue: err.message });
            return err instanceof Error ? err.message : t('adminLoadFailed');
        },
        [t],
    );

    const load = useCallback(async () => {
        setLoading(true);
        setLoadError(null);
        try {
            const [list, totals] = await Promise.all([
                api.adminListDonations({ status: tab, ...filters, page }),
                api.adminSummary(),
            ]);
            setData(list);
            setSummary(totals);
        } catch (err) {
            setLoadError(errorMessage(err));
        } finally {
            setLoading(false);
        }
    }, [tab, filters, page, errorMessage]);

    useEffect(() => {
        void load();
    }, [load]);

    function changeTab(next: AdminTab) {
        setTab(next);
        setPage(1);
    }

    function applyFilters(e: React.FormEvent) {
        e.preventDefault();
        setFilters({ ...draft });
        setPage(1);
    }

    function clearFilters() {
        setDraft(EMPTY_FILTERS);
        setFilters(EMPTY_FILTERS);
        setPage(1);
    }

    async function copyReference(reference: string) {
        try {
            await navigator.clipboard.writeText(reference);
            showToast(t('copied'), 'success');
        } catch {
            showToast(t('copyFailed'), 'error');
        }
    }

    async function handleExport() {
        setExporting(true);
        try {
            const { blob, filename, truncated } = await api.adminExportDonations({ status: tab, ...filters });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = filename;
            document.body.appendChild(link);
            link.click();
            link.remove();
            URL.revokeObjectURL(url);
            if (truncated) showToast(t('exportTruncated'), 'info');
        } catch (err) {
            showToast(errorMessage(err), 'error');
        } finally {
            setExporting(false);
        }
    }

    function openAction(kind: 'verify' | 'reject', donation: AdminDonation) {
        setReason('');
        setAction({ kind, donation });
    }

    async function confirmAction() {
        if (!action) return;
        const trimmed = reason.trim();
        if (action.kind === 'reject' && !trimmed) return;

        setActing(true);
        try {
            const result = action.kind === 'verify'
                ? await api.adminVerifyDonation(action.donation.id)
                : await api.adminRejectDonation(action.donation.id, trimmed);
            showToast(
                result.unchanged ? t('alreadyDone') : t(action.kind === 'verify' ? 'donationVerified' : 'donationRejected'),
                result.unchanged ? 'info' : 'success',
            );
            setAction(null);
            await load();
        } catch (err) {
            showToast(errorMessage(err), 'error');
        } finally {
            setActing(false);
        }
    }

    const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
    const hasFilters = Boolean(filters.q || filters.from || filters.to);

    return (
        <Layout>
            <div className="space-y-6">
                {/* Header */}
                <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
                    <div>
                        <h1 className="text-3xl font-bold text-gray-800 flex items-center gap-2">
                            <ShieldCheck className="w-8 h-8 text-orange-500" />
                            {t('adminTitle')}
                        </h1>
                        <p className="text-gray-600 mt-1 max-w-2xl">{t('adminSubtitle')}</p>
                    </div>
                    <button
                        onClick={() => void load()}
                        disabled={loading}
                        className="self-start md:self-auto flex items-center gap-2 px-4 py-2 rounded-xl border border-orange-200 bg-white text-orange-700 font-semibold text-sm hover:bg-orange-50 disabled:opacity-50"
                    >
                        <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                        {t('refresh')}
                    </button>
                </div>

                {/* Summary */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <SummaryCard
                        icon={Clock}
                        tone="amber"
                        label={t('statusPending')}
                        value={summary ? `₹${formatRupees(summary.pending.amount_paise)}` : '—'}
                        detail={summary ? t('donationsCount', { count: summary.pending.count }) : ''}
                    />
                    <SummaryCard
                        icon={CheckCircle}
                        tone="green"
                        label={t('summaryThisMonth')}
                        value={summary ? `₹${formatRupees(summary.this_month.amount_paise)}` : '—'}
                        detail={summary ? t('donationsCount', { count: summary.this_month.count }) : ''}
                    />
                    <SummaryCard
                        icon={IndianRupee}
                        tone="orange"
                        label={t('summaryAllTime')}
                        value={summary ? `₹${formatRupees(summary.all_time.amount_paise)}` : '—'}
                        detail={summary ? t('donationsCount', { count: summary.all_time.count }) : ''}
                    />
                </div>

                <div className="bg-white rounded-xl shadow-lg border border-orange-100 overflow-hidden">
                    {/* Tabs */}
                    <div className="flex overflow-x-auto border-b border-gray-100" role="tablist">
                        {TABS.map(({ key, label }) => (
                            <button
                                key={key}
                                role="tab"
                                aria-selected={tab === key}
                                onClick={() => changeTab(key)}
                                className={`flex items-center gap-2 px-5 py-3 text-sm font-semibold whitespace-nowrap border-b-2 transition-colors ${
                                    tab === key
                                        ? 'border-orange-500 text-orange-700 bg-orange-50/60'
                                        : 'border-transparent text-gray-500 hover:text-gray-800'
                                }`}
                            >
                                {t(label)}
                                {key === 'pending' && summary && summary.pending.count > 0 && (
                                    <span className="px-2 py-0.5 rounded-full bg-amber-500 text-white text-xs">{summary.pending.count}</span>
                                )}
                            </button>
                        ))}
                    </div>

                    {/* Filters */}
                    <form onSubmit={applyFilters} className="p-4 flex flex-col lg:flex-row gap-3 border-b border-gray-100 bg-gray-50/50">
                        <div className="relative flex-1">
                            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                                type="search"
                                value={draft.q}
                                onChange={(e) => setDraft({ ...draft, q: e.target.value })}
                                placeholder={t('searchPlaceholder')}
                                aria-label={t('searchPlaceholder')}
                                className="w-full pl-9 pr-3 py-2 rounded-lg border border-gray-200 text-sm focus:ring-2 focus:ring-orange-100 focus:border-orange-400"
                            />
                        </div>
                        <div className="flex gap-2 items-center">
                            <label className="text-xs text-gray-500" htmlFor="from">{t('fromDate')}</label>
                            <input
                                id="from"
                                type="date"
                                value={draft.from}
                                onChange={(e) => setDraft({ ...draft, from: e.target.value })}
                                className="px-2 py-2 rounded-lg border border-gray-200 text-sm"
                            />
                            <label className="text-xs text-gray-500" htmlFor="to">{t('toDate')}</label>
                            <input
                                id="to"
                                type="date"
                                value={draft.to}
                                onChange={(e) => setDraft({ ...draft, to: e.target.value })}
                                className="px-2 py-2 rounded-lg border border-gray-200 text-sm"
                            />
                        </div>
                        <div className="flex gap-2">
                            <button type="submit" className="px-4 py-2 rounded-lg bg-gray-900 text-white text-sm font-semibold hover:bg-gray-800">
                                {t('search')}
                            </button>
                            {hasFilters && (
                                <button type="button" onClick={clearFilters} className="px-3 py-2 rounded-lg text-sm text-gray-600 hover:bg-gray-100">
                                    {t('clearFilters')}
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => void handleExport()}
                                disabled={exporting}
                                className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-gray-200 bg-white text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                            >
                                {exporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                                {t('exportCsv')}
                            </button>
                        </div>
                    </form>

                    {/* List */}
                    {loadError ? (
                        <div className="p-10 text-center space-y-3">
                            <p className="text-red-600">{loadError}</p>
                            <button onClick={() => void load()} className="px-4 py-2 rounded-lg bg-orange-500 text-white text-sm font-semibold">
                                {t('retry')}
                            </button>
                        </div>
                    ) : loading && !data ? (
                        <div className="p-12 flex justify-center">
                            <Loader2 className="w-8 h-8 text-orange-500 animate-spin" />
                        </div>
                    ) : data && data.items.length === 0 ? (
                        <div className="p-12 text-center text-gray-500">
                            {tab === 'pending' && !hasFilters ? t('queueEmpty') : t('noDonationsFound')}
                        </div>
                    ) : (
                        <ul className={`divide-y divide-gray-100 ${loading ? 'opacity-60' : ''}`}>
                            {data?.items.map((donation) => (
                                <DonationRow
                                    key={donation.id}
                                    donation={donation}
                                    onVerify={() => openAction('verify', donation)}
                                    onReject={() => openAction('reject', donation)}
                                    onCopy={copyReference}
                                />
                            ))}
                        </ul>
                    )}

                    {/* Pagination */}
                    {data && data.total > data.pageSize && (
                        <div className="flex items-center justify-between px-4 py-3 border-t border-gray-100 text-sm text-gray-600">
                            <span>{t('pageOf', { page: data.page, pages: totalPages })}</span>
                            <div className="flex gap-2">
                                <button
                                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                                    disabled={page <= 1 || loading}
                                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-gray-200 disabled:opacity-40"
                                >
                                    <ChevronLeft className="w-4 h-4" />
                                    {t('previous')}
                                </button>
                                <button
                                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                                    disabled={page >= totalPages || loading}
                                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-gray-200 disabled:opacity-40"
                                >
                                    {t('next')}
                                    <ChevronRight className="w-4 h-4" />
                                </button>
                            </div>
                        </div>
                    )}
                </div>

                <SiteSettingsCard />
            </div>

            {/* Confirm verify / reject */}
            {action && (
                <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[100] p-4">
                    <div role="dialog" aria-modal="true" className="bg-white rounded-2xl max-w-md w-full shadow-2xl p-6 space-y-4">
                        <div className="flex items-start justify-between gap-4">
                            <h2 className="text-lg font-bold text-gray-800">
                                {t(action.kind === 'verify' ? 'confirmVerifyTitle' : 'confirmRejectTitle')}
                            </h2>
                            <button onClick={() => setAction(null)} aria-label={t('close')} className="p-1 rounded-lg hover:bg-gray-100">
                                <X className="w-5 h-5 text-gray-500" />
                            </button>
                        </div>

                        <div className="bg-gray-50 rounded-xl p-4 space-y-1 text-sm">
                            <p className="text-2xl font-bold text-gray-800">₹{formatRupees(paiseOf(action.donation))}</p>
                            <p className="text-gray-700">{action.donation.devotee?.name ?? '—'}</p>
                            {action.donation.devotee?.phone && (
                                <p className="text-gray-700 flex items-center gap-1">
                                    <Phone className="w-3.5 h-3.5 shrink-0" />
                                    {action.donation.devotee.phone}
                                </p>
                            )}
                            {action.donation.utr_number && (
                                <p className="font-mono text-gray-600">{action.donation.utr_number}</p>
                            )}
                            <p className="text-gray-500">{dayjs(action.donation.created_at).format('DD MMM YYYY, h:mm A')}</p>
                        </div>

                        {action.kind === 'verify' ? (
                            <p className="text-sm text-gray-600">
                                {t('confirmVerifyBody', { amount: formatRupees(paiseOf(action.donation)) })}
                            </p>
                        ) : (
                            <div className="space-y-2">
                                <label htmlFor="reason" className="block text-sm font-semibold text-gray-700">{t('rejectReasonLabel')}</label>
                                <div className="flex flex-wrap gap-2">
                                    {QUICK_REASONS.map((key) => (
                                        <button
                                            key={key}
                                            type="button"
                                            onClick={() => setReason(t(key))}
                                            className="px-2.5 py-1 rounded-full border border-gray-200 text-xs text-gray-600 hover:border-orange-300 hover:bg-orange-50"
                                        >
                                            {t(key)}
                                        </button>
                                    ))}
                                </div>
                                <textarea
                                    id="reason"
                                    rows={3}
                                    maxLength={MAX_REASON_LENGTH}
                                    value={reason}
                                    onChange={(e) => setReason(e.target.value)}
                                    className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm focus:ring-2 focus:ring-orange-100 focus:border-orange-400"
                                />
                            </div>
                        )}

                        <div className="flex gap-2 justify-end">
                            <button
                                onClick={() => setAction(null)}
                                className="px-4 py-2 rounded-xl border border-gray-200 text-gray-700 font-semibold text-sm hover:bg-gray-50"
                            >
                                {t('cancel')}
                            </button>
                            <button
                                onClick={() => void confirmAction()}
                                disabled={acting || (action.kind === 'reject' && !reason.trim())}
                                className={`flex items-center gap-2 px-4 py-2 rounded-xl text-white font-semibold text-sm disabled:opacity-40 ${
                                    action.kind === 'verify' ? 'bg-green-600 hover:bg-green-700' : 'bg-red-600 hover:bg-red-700'
                                }`}
                            >
                                {acting && <Loader2 className="w-4 h-4 animate-spin" />}
                                {t(action.kind === 'verify' ? 'verify' : 'reject')}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </Layout>
    );
}

const TONES = {
    amber: 'text-amber-600 bg-amber-50',
    green: 'text-green-600 bg-green-50',
    orange: 'text-orange-600 bg-orange-50',
};

function SummaryCard({ icon: Icon, tone, label, value, detail }: {
    icon: typeof Clock;
    tone: keyof typeof TONES;
    label: string;
    value: string;
    detail: string;
}) {
    return (
        <div className="bg-white rounded-xl p-5 shadow-lg border border-orange-100 flex items-start gap-4">
            <div className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${TONES[tone]}`}>
                <Icon className="w-6 h-6" />
            </div>
            <div className="min-w-0">
                <p className="text-sm text-gray-500">{label}</p>
                <p className="text-2xl font-bold text-gray-800 truncate">{value}</p>
                <p className="text-xs text-gray-500">{detail}</p>
            </div>
        </div>
    );
}

function DonationRow({ donation, onVerify, onReject, onCopy }: {
    donation: AdminDonation;
    onVerify: () => void;
    onReject: () => void;
    onCopy: (reference: string) => void;
}) {
    const { t } = useTranslation();
    const manual = donation.payment_channel === 'manual_upi';
    const reference = donation.utr_number ?? donation.transaction_id;
    const reviewer = donation.reviewer?.name ?? t('someone');

    return (
        <li className="p-4 md:px-6 grid gap-3 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.2fr)_auto] md:items-center">
            {/* Devotee */}
            <div className="min-w-0">
                <p className="font-semibold text-gray-800 truncate">{donation.devotee?.name ?? '—'}</p>
                {donation.devotee?.email && (
                    <p className="text-xs text-gray-500 flex items-center gap-1 truncate">
                        <Mail className="w-3 h-3 shrink-0" />
                        {donation.devotee.email}
                    </p>
                )}
                {donation.devotee?.phone && (
                    <p className="text-sm font-medium text-gray-700 flex items-center gap-1">
                        <Phone className="w-3.5 h-3.5 shrink-0" />
                        {donation.devotee.phone}
                    </p>
                )}
                <p className="text-xs text-gray-400 mt-0.5">
                    {t('submittedAt')}: {dayjs(donation.created_at).format('DD MMM YYYY, h:mm A')}
                </p>
            </div>

            {/* Amount and reference (older donations only) */}
            <div>
                <p className="text-lg font-bold text-gray-800">₹{formatRupees(paiseOf(donation))}</p>
                {reference && (
                    <button
                        type="button"
                        onClick={() => onCopy(reference)}
                        title={t('copy')}
                        className="font-mono text-sm text-gray-600 hover:text-orange-700 flex items-center gap-1 break-all text-left"
                    >
                        {reference}
                        <Copy className="w-3 h-3 shrink-0" />
                    </button>
                )}
                {!manual && <p className="text-xs text-gray-400">{t('legacyRazorpay')}</p>}
            </div>

            {/* Status */}
            <div className="space-y-1 min-w-0">
                <DonationStatusBadge status={donation.status} />
                {donation.reviewed_at && (donation.status === 'paid' || donation.status === 'rejected') && (
                    <p className="text-xs text-gray-500">
                        {t(donation.status === 'paid' ? 'verifiedBy' : 'rejectedBy', {
                            name: reviewer,
                            date: dayjs(donation.reviewed_at).format('DD MMM YYYY'),
                        })}
                    </p>
                )}
                {donation.status === 'rejected' && donation.rejection_reason && (
                    <p className="text-xs text-red-600">{donation.rejection_reason}</p>
                )}
            </div>

            {/* Actions */}
            <div className="flex gap-2 md:justify-end">
                {manual && (donation.status === 'pending' || donation.status === 'rejected') && (
                    <button
                        onClick={onVerify}
                        className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-green-600 text-white text-sm font-semibold hover:bg-green-700"
                    >
                        <CheckCircle className="w-4 h-4" />
                        {t('verify')}
                    </button>
                )}
                {manual && donation.status === 'pending' && (
                    <button
                        onClick={onReject}
                        className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-red-200 text-red-700 text-sm font-semibold hover:bg-red-50"
                    >
                        <XCircle className="w-4 h-4" />
                        {t('reject')}
                    </button>
                )}
                {manual && donation.status === 'paid' && (
                    <button onClick={onReject} className="px-2 py-1 rounded-lg text-xs text-gray-500 hover:text-red-700 hover:bg-red-50">
                        {t('markRejected')}
                    </button>
                )}
            </div>
        </li>
    );
}
