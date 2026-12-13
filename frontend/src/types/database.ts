/**
 * Hand-maintained mirror of backend/supabase/migrations/.
 *
 * Every table must carry a `Relationships` key: supabase-js constrains each table
 * to `GenericTable`, and a table missing it fails the constraint, which silently
 * collapses every query result in the app to `never`.
 */
export interface Database {
  public: {
    Tables: {
      profiles: {
        Row: {
          id: string;
          name: string;
          email: string;
          phone: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          name: string;
          email: string;
          phone?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          name?: string;
          email?: string;
          phone?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      donations: {
        Row: {
          id: string;
          user_id: string;
          amount: number;
          transaction_id: string | null;
          notes: string | null;
          created_at: string;
          razorpay_order_id: string | null;
          razorpay_payment_id: string | null;
          status: string;
          currency: string;
          amount_paise: number | null;
          method: string | null;
          receipt: string | null;
          failure_reason: string | null;
          paid_at: string | null;
          updated_at: string;
          // Manual UPI verification columns, added in
          // supabase/migrations/20261209120000_manual_upi_verification.sql.
          // Razorpay rows carry payment_channel='razorpay' and keep these null.
          payment_channel: string;
          /** The 12-digit UPI reference the devotee typed. Only on donations from before 20261212120000. */
          utr_number: string | null;
          /** The admin who verified or rejected the donation. */
          reviewed_by: string | null;
          reviewed_at: string | null;
          /** Shown to the devotee when status is 'rejected'. */
          rejection_reason: string | null;
          /** Assigned by a database trigger when the donation is first verified, e.g. SBT/2026-27/00001. */
          receipt_number: string | null;
        };
        // NOTE: donations are written exclusively by the backend using the service
        // role key. The browser has SELECT access only - the INSERT/UPDATE/DELETE
        // policies were dropped in
        // supabase/migrations/20260819120000_add_razorpay_payment_fields.sql.
        // These shapes exist because supabase-js requires them; a write attempted
        // from the browser is rejected by the database with error 42501.
        Insert: {
          id?: string;
          user_id: string;
          amount: number;
          transaction_id?: string | null;
          notes?: string | null;
          created_at?: string;
          razorpay_order_id?: string | null;
          razorpay_payment_id?: string | null;
          status?: string;
          currency?: string;
          amount_paise?: number | null;
          method?: string | null;
          receipt?: string | null;
          failure_reason?: string | null;
          paid_at?: string | null;
          updated_at?: string;
          payment_channel?: string;
          utr_number?: string | null;
          reviewed_by?: string | null;
          reviewed_at?: string | null;
          rejection_reason?: string | null;
          receipt_number?: string | null;
        };
        Update: {
          id?: string;
          user_id?: string;
          amount?: number;
          transaction_id?: string | null;
          notes?: string | null;
          created_at?: string;
          razorpay_order_id?: string | null;
          razorpay_payment_id?: string | null;
          status?: string;
          currency?: string;
          amount_paise?: number | null;
          method?: string | null;
          receipt?: string | null;
          failure_reason?: string | null;
          paid_at?: string | null;
          updated_at?: string;
          payment_channel?: string;
          utr_number?: string | null;
          reviewed_by?: string | null;
          reviewed_at?: string | null;
          rejection_reason?: string | null;
          receipt_number?: string | null;
        };
        Relationships: [];
      };
      admin_users: {
        // One row per temple-office account allowed into /admin. RLS lets a user
        // read only their own row; there are no write policies, so access is
        // granted from the Supabase SQL editor.
        Row: {
          user_id: string;
          created_at: string;
        };
        Insert: {
          user_id: string;
          created_at?: string;
        };
        Update: {
          user_id?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      site_settings: {
        // Exactly one row (id is always true). Everyone may read the names;
        // only the backend writes, from POST /api/admin/settings. updated_by is
        // not readable from the browser, so it is left out of Row.
        Row: {
          temple_name_en: string;
          /** null: show the English name in Kannada too. */
          temple_name_kn: string | null;
          updated_at: string;
        };
        Insert: {
          temple_name_en: string;
          temple_name_kn?: string | null;
          updated_at?: string;
        };
        Update: {
          temple_name_en?: string;
          temple_name_kn?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_settings: {
        Row: {
          id: string;
          user_id: string;
          notifications_enabled: boolean;
          sms_enabled: boolean;
          last_reminder_sent: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          notifications_enabled?: boolean;
          sms_enabled?: boolean;
          last_reminder_sent?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          notifications_enabled?: boolean;
          sms_enabled?: boolean;
          last_reminder_sent?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      [_ in never]: never;
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
}
