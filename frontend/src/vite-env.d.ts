/// <reference types="vite/client" />

// Payments need no browser SDK. Devotees pay the temple's UPI ID from their own
// UPI app (the page builds a standard upi://pay link and QR from VITE_UPI_VPA),
// then submit the UPI reference for the temple office to verify.

interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
  readonly VITE_SUPABASE_URL: string;
  readonly VITE_SUPABASE_ANON_KEY: string;
  /** The temple's UPI ID that donations are paid into, e.g. templename@okhdfcbank. */
  readonly VITE_UPI_VPA?: string;
  /** The account holder's name exactly as the bank shows it to payers. */
  readonly VITE_UPI_PAYEE_NAME?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
