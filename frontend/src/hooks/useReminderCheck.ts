import { useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { supabase } from '../lib/supabase';
import { api, ApiError } from '../lib/api';
import dayjs from 'dayjs';

/**
 * Monthly donation reminder.
 *
 * Decides *whether* a reminder is due (30 days since the last paid donation,
 * 7-day cooldown, notifications enabled) and then asks the backend to send it.
 *
 * Everything about WHO is notified and on WHICH channels is decided server-side
 * from the access token - this hook deliberately sends no name, email or phone.
 * The backend ignores body identity anyway (Requirement 9.5).
 */
export function useReminderCheck() {
  const { user } = useAuth();
  const { showToast } = useToast();

  useEffect(() => {
    if (!user) return;

    const checkReminder = async () => {
      try {
        const { data: settings } = await supabase
          .from('user_settings')
          .select('*')
          .eq('user_id', user.id)
          .maybeSingle();

        if (!settings || !settings.notifications_enabled) {
          return;
        }

        const { data: lastDonation } = await supabase
          .from('donations')
          .select('created_at')
          .eq('user_id', user.id)
          .eq('status', 'paid')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (!lastDonation) {
          return;
        }

        const lastDonationDate = dayjs(lastDonation.created_at);
        const now = dayjs();
        const daysSinceLastDonation = now.diff(lastDonationDate, 'day');

        if (daysSinceLastDonation < 30) {
          return;
        }

        const lastReminderSent = settings.last_reminder_sent
          ? dayjs(settings.last_reminder_sent)
          : null;

        const shouldSendReminder =
          !lastReminderSent || now.diff(lastReminderSent, 'day') >= 7;

        if (!shouldSendReminder) {
          return;
        }

        // Send FIRST, then stamp the cooldown.
        //
        // The old order was the other way round: it wrote last_reminder_sent
        // unconditionally, so a failed send (an expired session, a provider
        // outage) silently burned the devotee's next 7 days of eligibility. Now
        // a failure leaves the cooldown untouched and tomorrow's check retries.
        await api.sendReminder();

        await supabase
          .from('user_settings')
          .update({ last_reminder_sent: now.toISOString() })
          .eq('user_id', user.id);

        // Only claim a reminder was sent once the server says it was.
        showToast(
          'It has been a month since your last donation. A reminder has been sent to your email/mobile.',
          'info'
        );
      } catch (error) {
        // Reminders are ambient, not something the devotee asked for, so a
        // failure is logged rather than shown as an error toast. The cooldown
        // was not written, so the next check will try again.
        if (error instanceof ApiError) {
          console.error(`Reminder send failed (${error.status}${error.code ? ` ${error.code}` : ''}):`, error.message);
        } else {
          console.error('Error checking reminder:', error);
        }
      }
    };

    checkReminder();

    const interval = setInterval(checkReminder, 24 * 60 * 60 * 1000);

    return () => clearInterval(interval);
  }, [user, showToast]);
}
