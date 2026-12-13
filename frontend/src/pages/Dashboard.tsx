import { useState, useEffect, useCallback } from 'react';
import { Layout } from '../components/Layout';
import { DonationModal } from '../components/DonationModal';
import { DonationStatusBadge } from '../components/DonationStatusBadge';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { Heart, TrendingUp, IndianRupee, Clock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import dayjs from 'dayjs';

interface Donation {
  id: string;
  amount: number;
  status: string;
  created_at: string;
}

/** Statuses a devotee sees. 'created' and 'failed' are abandoned Razorpay attempts. */
const VISIBLE_STATUSES = ['pending', 'paid', 'rejected', 'refunded'];

export function Dashboard() {
  const { profile, user } = useAuth();
  const { t } = useTranslation();
  const [showDonateModal, setShowDonateModal] = useState(false);
  const [recentDonations, setRecentDonations] = useState<Donation[]>([]);
  const [totalDonations, setTotalDonations] = useState(0);
  const [lastDonation, setLastDonation] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState(0);

  // Reads only. Donations are written exclusively by the backend service role;
  // RLS grants the browser SELECT on its own rows and nothing more.
  const loadDonationStats = useCallback(async () => {
    if (!user) return;
    try {
      const { data, error } = await supabase
        .from('donations')
        .select('id, amount, status, created_at')
        .eq('user_id', user.id)
        .in('status', VISIBLE_STATUSES)
        .order('created_at', { ascending: false });

      if (error) throw error;

      const rows = data ?? [];
      // Only verified donations count towards the total.
      const verified = rows.filter((d) => d.status === 'paid');
      setRecentDonations(rows.slice(0, 3));
      setTotalDonations(verified.reduce((sum, d) => sum + Number(d.amount), 0));
      setLastDonation(verified[0]?.created_at ?? null);
      setPendingCount(rows.filter((d) => d.status === 'pending').length);
    } catch (error) {
      console.error('Error loading donation stats:', error);
    }
  }, [user]);

  useEffect(() => {
    if (user) {
      loadDonationStats();
    }
  }, [user, loadDonationStats]);

  return (
    <Layout>
      <div className="space-y-8">
        {/* Banner */}
        <div className="relative h-64 rounded-2xl overflow-hidden shadow-2xl">
          <img
            src="https://images.pexels.com/photos/12398207/pexels-photo-12398207.jpeg"
            alt="Temple"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/30 to-transparent flex items-end">
            <div className="p-6 md:p-8 w-full">
              <h1 className="text-2xl md:text-4xl font-bold text-white mb-2">
                {t('welcome')}, {profile?.name}!
              </h1>
              <p className="text-white/90 text-lg">
                {t('greeting')}
              </p>
            </div>
          </div>
        </div>

        {/* Stats Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="bg-white rounded-xl p-6 shadow-lg border border-orange-100">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-gray-600 font-medium">{t('totalDonations')}</h3>
              <IndianRupee className="w-8 h-8 text-orange-500" />
            </div>
            <p className="text-3xl font-bold text-gray-800">Rs.{totalDonations.toFixed(2)}</p>
            {pendingCount > 0 && (
              <p className="mt-2 flex items-center gap-1.5 text-xs text-amber-700">
                <Clock className="w-3.5 h-3.5" />
                {t('pendingVerificationCount', { count: pendingCount })}
              </p>
            )}
          </div>

          <div className="bg-white rounded-xl p-6 shadow-lg border border-orange-100">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-gray-600 font-medium">{t('lastDonation')}</h3>
              <TrendingUp className="w-8 h-8 text-amber-500" />
            </div>
            <p className="text-lg font-semibold text-gray-800">
              {lastDonation ? dayjs(lastDonation).format('MMM DD, YYYY') : t('noDonationsYet')}
            </p>
          </div>

          <div className="bg-gradient-to-br from-orange-500 to-amber-600 rounded-xl p-6 shadow-lg">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-white font-medium">{t('makeDonation')}</h3>
              <Heart className="w-8 h-8 text-white" />
            </div>
            <button
              onClick={() => setShowDonateModal(true)}
              className="w-full bg-white text-orange-600 py-2 rounded-lg font-medium hover:bg-orange-50 transition-colors"
            >
              {t('donateNow')}
            </button>
          </div>
        </div>

        {/* Recent Donations Table */}
        <div className="bg-white rounded-xl p-6 shadow-lg border border-orange-100">
          <h2 className="text-xl font-bold text-gray-800 mb-4">{t('recentDonations')}</h2>
          {recentDonations.length > 0 ? (
            <div className="space-y-3">
              {recentDonations.map((donation) => (
                <div
                  key={donation.id}
                  className="flex items-center justify-between py-3 border-b border-gray-100 last:border-0"
                >
                  <div>
                    <p className="font-semibold text-gray-800">Rs.{Number(donation.amount).toFixed(2)}</p>
                    <p className="text-sm text-gray-500">
                      {dayjs(donation.created_at).format('MMM DD, YYYY, h:mm A')}
                    </p>
                  </div>
                  <DonationStatusBadge status={donation.status} />
                </div>
              ))}
            </div>
          ) : (
            <p className="text-gray-500 text-center py-8">{t('noDonationsMessage')}</p>
          )}
        </div>
      </div>

      <DonationModal
        open={showDonateModal}
        onClose={() => setShowDonateModal(false)}
        onSubmitted={loadDonationStats}
      />
    </Layout>
  );
}
