import { useMemo, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
    AlertCircle, ArrowLeft, ArrowRight, CheckCircle, Clock, Copy, Heart, Loader2, QrCode, Smartphone, X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { ApiError, api } from '../lib/api';
import {
    AMOUNT_RE, MAX_RUPEES, MIN_RUPEES, UPI_PAYEE_NAME, UPI_VPA,
    buildUpiUri, detectPlatform, formatRupees, isUpiConfigured, paymentNote,
} from '../lib/upi';

const PRESETS = [100, 500, 1000, 2000];

type Step = 'amount' | 'pay' | 'submitted';

interface DonationModalProps {
    open: boolean;
    onClose: () => void;
    /** Called after a donation is submitted, so the page can refresh its list. */
    onSubmitted: () => void;
}

/**
 * Donate in two steps: choose an amount, then pay the temple's UPI ID from any
 * UPI app and tap "I have paid". The donation is saved as "awaiting
 * verification" until the temple office finds the payment by the devotee's name,
 * mobile number and amount.
 */
export function DonationModal({ open, onClose, onSubmitted }: DonationModalProps) {
    const { t } = useTranslation();
    const { profile } = useAuth();
    const { showToast } = useToast();

    const [step, setStep] = useState<Step>('amount');
    const [amount, setAmount] = useState('');
    const [amountError, setAmountError] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);
    const [showQr, setShowQr] = useState(false);

    const platform = useMemo(detectPlatform, []);
    const isMobile = platform.isIOS || platform.isAndroid;
    const canOpenApp = platform.isAndroid && !platform.isInApp;

    if (!open) return null;

    const upiUri = amount && !amountError ? buildUpiUri({ amount, note: paymentNote(profile?.name) }) : '';
    const amountLabel = amount ? formatRupees(Math.round(Number(amount) * 100)) : '';

    function validateAmount(value: string): string | null {
        const trimmed = value.trim();
        if (!trimmed || !AMOUNT_RE.test(trimmed)) return t('enterValidAmount');
        const rupees = Number(trimmed);
        if (rupees < MIN_RUPEES || rupees > MAX_RUPEES) return t('amountOutOfRange');
        return null;
    }

    function handleAmountChange(value: string) {
        setAmount(value);
        setAmountError(value.trim() ? validateAmount(value) : null);
    }

    function handleContinue(e: React.FormEvent) {
        e.preventDefault();
        const error = validateAmount(amount);
        setAmountError(error);
        if (error) return;
        setAmount(amount.trim());
        // Desktop has no UPI app to hand off to, so lead with the QR code.
        setShowQr(!isMobile);
        setStep('pay');
    }

    async function copyVpa() {
        try {
            await navigator.clipboard.writeText(UPI_VPA);
            showToast(t('upiIdCopied'), 'success');
        } catch {
            showToast(t('copyFailed'), 'error');
        }
    }

    async function handleConfirmPaid() {
        if (submitting) return;
        setSubmitting(true);
        try {
            await api.submitDonation({ amount });
            setStep('submitted');
            onSubmitted();
        } catch (err) {
            const code = err instanceof ApiError ? err.code : null;
            const message = code
                ? t(`apiError_${code}`, { defaultValue: (err as Error).message })
                : t('donationFailed');
            showToast(message, 'error');
        } finally {
            setSubmitting(false);
        }
    }

    function handleClose() {
        setStep('amount');
        setAmount('');
        setAmountError(null);
        setShowQr(false);
        onClose();
    }

    const title =
        step === 'amount' ? t('chooseAmount')
            : step === 'pay' ? t('payWithUpi')
                : t('donationSubmitted');

    return (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[100] p-4">
            <div
                role="dialog"
                aria-modal="true"
                aria-label={title}
                className="bg-white rounded-3xl max-w-md w-full shadow-2xl max-h-[90vh] flex flex-col overflow-hidden"
            >
                <div className="bg-gradient-to-r from-orange-500 to-amber-600 p-6 flex items-center justify-between text-white relative">
                    <div className="pr-12">
                        <h2 className="text-xl font-bold">{title}</h2>
                        {step !== 'submitted' && (
                            <p className="text-xs text-white/80 mt-1">
                                {t('stepOf', { step: step === 'amount' ? 1 : 2, total: 2 })}
                            </p>
                        )}
                    </div>
                    <button
                        onClick={handleClose}
                        disabled={submitting}
                        className="absolute top-4 right-4 p-2 bg-black/10 hover:bg-black/20 rounded-full transition-colors z-10 disabled:opacity-50"
                        aria-label={t('close')}
                    >
                        <X className="w-6 h-6 text-white" />
                    </button>
                </div>

                <div className="p-8 overflow-y-auto flex-1 custom-scrollbar">
                    {!isUpiConfigured && (
                        <div className="flex items-start gap-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl p-3">
                            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                            <span>{t('upiNotConfigured')}</span>
                        </div>
                    )}

                    {/* ------------------------------ 1. AMOUNT ----------------------------- */}
                    {isUpiConfigured && step === 'amount' && (
                        <form onSubmit={handleContinue} className="space-y-6">
                            <div className="space-y-3">
                                <label htmlFor="amount" className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">
                                    {t('donationAmount')}
                                </label>
                                <div className="relative">
                                    <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 text-lg font-semibold">₹</span>
                                    <input
                                        id="amount"
                                        type="text"
                                        inputMode="decimal"
                                        autoFocus
                                        value={amount}
                                        onChange={(e) => handleAmountChange(e.target.value)}
                                        className={`w-full pl-10 pr-4 py-3 bg-gray-50 border-2 rounded-xl focus:ring-4 transition-all text-xl font-bold text-gray-800 ${
                                            amountError
                                                ? 'border-red-300 focus:border-red-500 focus:ring-red-100'
                                                : 'border-gray-100 focus:ring-orange-100 focus:border-orange-500'
                                        }`}
                                        placeholder="0"
                                    />
                                </div>
                                {amountError && (
                                    <div className="flex items-center gap-1.5 mt-2 text-xs text-red-500 font-medium">
                                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                        <span>{amountError}</span>
                                    </div>
                                )}

                                <div className="grid grid-cols-4 gap-2">
                                    {PRESETS.map((preset) => (
                                        <button
                                            key={preset}
                                            type="button"
                                            onClick={() => { setAmount(String(preset)); setAmountError(null); }}
                                            className={`py-2 px-1 border-2 rounded-xl transition-all font-bold text-sm ${
                                                amount === String(preset)
                                                    ? 'bg-orange-500 border-orange-500 text-white shadow-lg shadow-orange-200'
                                                    : 'border-gray-100 text-gray-600 hover:border-orange-200 hover:bg-orange-50'
                                            }`}
                                        >
                                            ₹{preset.toLocaleString('en-IN')}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div className="flex items-start gap-2 text-xs text-gray-500 bg-gray-50 rounded-xl p-3">
                                <Smartphone className="w-4 h-4 shrink-0 text-orange-500 mt-0.5" />
                                <span>{t('manualUpiIntro')}</span>
                            </div>

                            <button
                                type="submit"
                                className="w-full bg-gradient-to-r from-orange-500 to-amber-600 hover:from-orange-600 hover:to-amber-700 active:scale-[0.99] text-white py-4 px-6 rounded-2xl font-bold shadow-lg shadow-orange-200 transition-all flex items-center justify-center gap-3 text-base group"
                            >
                                <Heart className="w-5 h-5 fill-white/20" />
                                <span>
                                    {t('continueToPay')}{' '}
                                    {amount && !amountError ? `₹${Number(amount).toLocaleString('en-IN')}` : ''}
                                </span>
                                <ArrowRight className="w-5 h-5 group-hover:translate-x-1 transition-transform" />
                            </button>
                        </form>
                    )}

                    {/* ------------------------------- 2. PAY ------------------------------- */}
                    {isUpiConfigured && step === 'pay' && (
                        <div className="space-y-5">
                            <div className="text-center">
                                <p className="text-xs font-bold text-gray-500 uppercase tracking-wider">{t('amountToPay')}</p>
                                <p className="text-3xl font-bold text-gray-800 mt-1">₹{amountLabel}</p>
                            </div>

                            {platform.isInApp && (
                                <div className="flex items-start gap-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-3">
                                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                                    <span>{t('openInBrowserNote')}</span>
                                </div>
                            )}

                            {/* A real anchor, never window.location: browsers only hand a
                                custom scheme to an app on a direct tap. */}
                            {canOpenApp && (
                                <a
                                    href={upiUri}
                                    className="w-full bg-gradient-to-r from-orange-500 to-amber-600 text-white py-4 px-6 rounded-2xl font-bold shadow-lg shadow-orange-200 flex items-center justify-center gap-3"
                                >
                                    <Smartphone className="w-5 h-5" />
                                    {t('openUpiApp')}
                                </a>
                            )}

                            {isMobile && (
                                <button
                                    type="button"
                                    onClick={() => setShowQr((v) => !v)}
                                    className="w-full flex items-center justify-center gap-2 text-sm font-semibold text-orange-600 hover:text-orange-700"
                                >
                                    <QrCode className="w-4 h-4" />
                                    {showQr ? t('hideQr') : t('showQrInstead')}
                                </button>
                            )}

                            {showQr && (
                                <div className="flex flex-col items-center gap-2">
                                    <div className="p-4 bg-white border-2 border-gray-100 rounded-2xl">
                                        <QRCodeSVG value={upiUri} size={220} level="M" marginSize={2} />
                                    </div>
                                    <p className="text-sm text-gray-500 text-center">
                                        {platform.isIOS ? t('scanQrIos') : t('scanWithAnyUpiApp')}
                                    </p>
                                </div>
                            )}

                            <div className="bg-gray-50 rounded-2xl p-4 space-y-1">
                                <p className="text-xs font-bold text-gray-500 uppercase tracking-wider">{t('orPayToUpiId')}</p>
                                <div className="flex items-center justify-between gap-2">
                                    <span className="font-mono text-gray-800 break-all">{UPI_VPA}</span>
                                    <button
                                        type="button"
                                        onClick={copyVpa}
                                        className="shrink-0 flex items-center gap-1 text-xs font-semibold text-orange-600 hover:text-orange-700 px-2 py-1 rounded-lg hover:bg-orange-50"
                                    >
                                        <Copy className="w-3.5 h-3.5" />
                                        {t('copy')}
                                    </button>
                                </div>
                                {UPI_PAYEE_NAME && (
                                    <p className="text-xs text-gray-500">{t('payeeNameIs', { name: UPI_PAYEE_NAME })}</p>
                                )}
                            </div>

                            <p className="text-xs text-gray-500">{t('afterPayingNote')}</p>

                            <div className="flex gap-2">
                                <button
                                    type="button"
                                    onClick={() => setStep('amount')}
                                    disabled={submitting}
                                    className="flex items-center justify-center gap-1 px-4 py-3 rounded-2xl border-2 border-gray-100 text-gray-600 font-semibold hover:bg-gray-50 disabled:opacity-40"
                                >
                                    <ArrowLeft className="w-4 h-4" />
                                    {t('back')}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => void handleConfirmPaid()}
                                    disabled={submitting}
                                    className="flex-1 bg-gray-900 hover:bg-gray-800 text-white py-3 rounded-2xl font-bold transition-colors disabled:opacity-60 flex items-center justify-center gap-2"
                                >
                                    {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                                    {t('iHavePaid')}
                                </button>
                            </div>
                        </div>
                    )}

                    {/* ----------------------------- SUBMITTED ------------------------------ */}
                    {step === 'submitted' && (
                        <div className="text-center space-y-5">
                            <div className="w-20 h-20 mx-auto bg-amber-100 rounded-full flex items-center justify-center">
                                <Clock className="w-11 h-11 text-amber-600" />
                            </div>
                            <div className="space-y-2">
                                <h3 className="text-xl font-bold text-gray-800">{t('thankYou')}</h3>
                                <p className="text-gray-600">{t('submittedMessage', { amount: amountLabel })}</p>
                            </div>
                            <div className="flex items-start gap-2 text-xs text-gray-500 text-left">
                                <CheckCircle className="w-4 h-4 shrink-0 text-green-600 mt-0.5" />
                                <span>{t('verificationEmailNote')}</span>
                            </div>
                            <button
                                onClick={handleClose}
                                className="w-full bg-gray-900 hover:bg-gray-800 text-white py-3 rounded-2xl font-bold transition-colors"
                            >
                                {t('done')}
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
