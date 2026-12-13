import { useState, useEffect } from 'react';
import { Layout } from '../components/Layout';
import { DonationStatusBadge } from '../components/DonationStatusBadge';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { supabase } from '../lib/supabase';
import { api } from '../lib/api';
import { Receipt, Calendar, IndianRupee, Download, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import dayjs from 'dayjs';

interface Donation {
  id: string;
  amount: number;
  status: string;
  /** The Razorpay payment id on older donations; null on manual UPI ones. */
  transaction_id: string | null;
  created_at: string;
  /** Only on UPI donations submitted before devotees stopped entering the UTR. */
  utr_number: string | null;
  rejection_reason: string | null;
  /** Issued when the temple office verifies the donation, e.g. SBT/2026-27/00001. */
  receipt_number: string | null;
}

/** Statuses a devotee sees. 'created' and 'failed' are abandoned Razorpay attempts. */
const VISIBLE_STATUSES = ['pending', 'paid', 'rejected', 'refunded'];

/**
 * The reference a devotee can look up in their own UPI app or bank statement:
 * the UTR they typed for an older UPI donation, or the Razorpay payment id that
 * transaction_id holds. Newer UPI donations have neither.
 */
function donationReference(donation: Donation): string | null {
  return donation.utr_number ?? donation.transaction_id;
}

export function History() {
  const { user } = useAuth();
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [donations, setDonations] = useState<Donation[]>([]);
  const [loading, setLoading] = useState(true);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  useEffect(() => {
    if (user) {
      loadDonations();
    }
  }, [user]);

  const loadDonations = async () => {
    try {
      const { data, error } = await supabase
        .from('donations')
        .select('id, amount, status, transaction_id, created_at, utr_number, rejection_reason, receipt_number')
        .eq('user_id', user!.id)
        .in('status', VISIBLE_STATUSES)
        .order('created_at', { ascending: false });

      if (error) throw error;
      setDonations(data || []);
    } catch (error) {
      console.error('Error loading donations:', error);
    } finally {
      setLoading(false);
    }
  };

  // Only verified donations count towards the total.
  const totalAmount = donations
    .filter((d) => d.status === 'paid')
    .reduce((sum, d) => sum + Number(d.amount), 0);

  const handleDownload = async (donation: Donation) => {
    setDownloadingId(donation.id);
    try {
      const { blob, filename } = await api.downloadReceipt(donation.id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error('Receipt download failed:', error);
      showToast(t('receiptDownloadFailed'), 'error');
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <Layout>
      <div className="space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <h1 className="text-3xl font-bold text-gray-800">{t('donationHistory')}</h1>
          <div className="bg-gradient-to-r from-orange-500 to-amber-600 text-white px-6 py-3 rounded-xl shadow-lg w-full md:w-auto">
            <p className="text-sm opacity-90">{t('totalContributed')}</p>
            <p className="text-2xl font-bold">Rs.{totalAmount.toFixed(2)}</p>
          </div>
        </div>

        {loading ? (
          <div className="bg-white rounded-xl p-12 shadow-lg border border-orange-100 text-center">
            <div className="w-12 h-12 border-4 border-orange-400 border-t-transparent rounded-full animate-spin mx-auto"></div>
            <p className="text-gray-600 mt-4">{t('loadingHistory')}</p>
          </div>
        ) : donations.length > 0 ? (
          <div className="bg-white rounded-xl shadow-lg border border-orange-100 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gradient-to-r from-orange-50 to-amber-50 border-b border-orange-100">
                  <tr>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700">
                      {t('dateTime')}
                    </th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700">
                      {t('upiReference')}
                    </th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700">
                      {t('receipt')}
                    </th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700">
                      {t('status')}
                    </th>
                    <th className="px-6 py-4 text-right text-sm font-semibold text-gray-700">
                      {t('amount')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {donations.map((donation) => (
                    <tr key={donation.id} className="hover:bg-orange-50/50 transition-colors">
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 bg-orange-100 rounded-lg flex items-center justify-center">
                            <Calendar className="w-5 h-5 text-orange-600" />
                          </div>
                          <div>
                            <p className="font-medium text-gray-800">
                              {dayjs(donation.created_at).format('MMM DD, YYYY')}
                            </p>
                            <p className="text-sm text-gray-500">
                              {dayjs(donation.created_at).format('h:mm A')}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        {donationReference(donation) ? (
                          <div className="flex items-center gap-2">
                            <Receipt className="w-4 h-4 text-gray-400" />
                            <span className="font-mono text-sm text-gray-600 break-all">
                              {donationReference(donation)}
                            </span>
                          </div>
                        ) : (
                          <span className="text-gray-300">—</span>
                        )}
                      </td>
                      <td className="px-6 py-4">
                        {donation.status === 'paid' && donation.receipt_number ? (
                          <div className="flex flex-col items-start gap-1.5">
                            <span className="font-mono text-sm text-gray-700 whitespace-nowrap">
                              {donation.receipt_number}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleDownload(donation)}
                              disabled={downloadingId === donation.id}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-orange-200 bg-white text-xs font-semibold text-orange-600 hover:bg-orange-50 disabled:opacity-50 transition-colors"
                              aria-label={`${t('downloadReceipt')} ${donation.receipt_number}`}
                            >
                              {downloadingId === donation.id
                                ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                : <Download className="w-3.5 h-3.5" />}
                              {t('downloadReceipt')}
                            </button>
                          </div>
                        ) : donation.status === 'pending' ? (
                          <span className="text-xs text-gray-400">{t('receiptPending')}</span>
                        ) : (
                          <span className="text-gray-300">—</span>
                        )}
                      </td>
                      <td className="px-6 py-4">
                        <DonationStatusBadge status={donation.status} />
                        {donation.status === 'rejected' && donation.rejection_reason && (
                          <p className="mt-1 text-xs text-red-600 max-w-xs">{donation.rejection_reason}</p>
                        )}
                      </td>
                      <td className="px-6 py-4 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <IndianRupee className={`w-4 h-4 ${donation.status === 'paid' ? 'text-green-600' : 'text-gray-400'}`} />
                          <span className={`text-lg font-semibold ${donation.status === 'paid' ? 'text-green-600' : 'text-gray-500'}`}>
                            {Number(donation.amount).toFixed(2)}
                          </span>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="bg-white rounded-xl p-12 shadow-lg border border-orange-100 text-center">
            <div className="w-20 h-20 bg-orange-100 rounded-full flex items-center justify-center mx-auto mb-4">
              <Receipt className="w-10 h-10 text-orange-600" />
            </div>
            <h3 className="text-xl font-semibold text-gray-800 mb-2">{t('noDonationsHistoryTitle')}</h3>
            <p className="text-gray-600 mb-6">
              {t('noDonationsHistoryMsg')}
            </p>
          </div>
        )}
      </div>
    </Layout>
  );
}
