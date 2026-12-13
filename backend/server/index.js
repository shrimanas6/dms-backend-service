import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import nodemailer from 'nodemailer';
import twilio from 'twilio';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { createClient } from '@supabase/supabase-js';

// Notification_Service modules (see backend/server/notifications/).
import { loadProviderConfig } from './notifications/config.js';
import { createAuthMiddleware } from './notifications/auth.js';
import { createRateLimiter, createRateLimitMiddleware } from './notifications/rate-limiter.js';
import { createRecipientLoader } from './notifications/recipient.js';
import { createRecordWriter } from './notifications/record.js';
import { createSmsSender } from './notifications/sms-sender.js';
import { sendEmail as sendEmailRaw } from './notifications/email-sender.js';
import { createFast2SmsProvider, createTwilioProvider } from './notifications/providers/sms.js';
import { createResendProvider, createNodemailerProvider } from './notifications/providers/email.js';
import { createNotificationService, buildTestMessage } from './notifications/service.js';

// Manual UPI donations and the admin dashboard API.
import { createDonationService } from './payments/donations.js';
import { registerDonationRoutes } from './payments/routes.js';
import { createRequireAdmin, registerAdminRoutes } from './admin/routes.js';
import { createSiteSettingsService } from './admin/site-settings.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Load .env from backend root
dotenv.config({ path: join(__dirname, '../.env') });

const app = express();

// Configure CORS for production
const corsOptions = {
    origin: process.env.FRONTEND_URL || 'http://localhost:5173',
    credentials: true,
    optionsSuccessStatus: 200
};
app.use(cors(corsOptions));

// The server runs behind one reverse proxy (Caddy in production), so req.ip is
// the proxy's address unless Express is told to trust that one hop.
app.set('trust proxy', 1);

// Health check for the uptime monitor and the container's HEALTHCHECK.
app.get('/health', (req, res) => res.json({ ok: true }));

app.use(express.json({ limit: '100kb' }));

// Nodemailer setup
const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.ethereal.email',
    port: process.env.SMTP_PORT || 587,
    secure: false,
    auth: {
        user: process.env.SMTP_USER || 'test@ethereal.email',
        pass: process.env.SMTP_PASS || 'testpass',
    },
});

// Twilio setup (optional)
const twilioClient = process.env.TWILIO_SID && process.env.TWILIO_AUTH_TOKEN
    ? twilio(process.env.TWILIO_SID, process.env.TWILIO_AUTH_TOKEN)
    : null;

// ---------------------------------------------------------------------------
// Supabase (service role)
//
// The service role key bypasses row level security. It is what lets the backend
// own the donations table while the browser is restricted to reading its own
// rows. It must never reach the frontend.
// ---------------------------------------------------------------------------
const supabaseAdmin = process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
        auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    })
    : null;

// Fail loudly at boot rather than on the first donation.
const missingEnv = [
    ['SUPABASE_URL', process.env.SUPABASE_URL],
    ['SUPABASE_SERVICE_ROLE_KEY', process.env.SUPABASE_SERVICE_ROLE_KEY],
].filter(([, value]) => !value).map(([name]) => name);

if (missingEnv.length) {
    console.error(`❌ Missing required environment variables: ${missingEnv.join(', ')}`);
    console.error('   Donations and the admin dashboard will not work. See backend/.env.example.');
    if (process.env.NODE_ENV === 'production') process.exit(1);
}

/**
 * Verifies the caller's Supabase access token and attaches the trusted user to
 * req.user. Handlers must take the user id from req.user.id and never from the
 * request body.
 *
 * Uses supabaseAdmin.auth.getUser() rather than verifying the JWT locally: it
 * needs no extra dependency, keeps working if the project migrates to asymmetric
 * signing keys, and detects sessions that have been revoked.
 */
async function requireAuth(req, res, next) {
    if (!supabaseAdmin) {
        return res.status(503).json({ error: 'Server auth is not configured' });
    }

    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
    if (!token) {
        return res.status(401).json({ error: 'Missing authorization token' });
    }

    try {
        const { data, error } = await supabaseAdmin.auth.getUser(token);
        if (error || !data?.user) {
            return res.status(401).json({ error: 'Invalid or expired session' });
        }
        req.user = data.user;
        next();
    } catch (err) {
        console.error('Auth check failed:', err);
        return res.status(503).json({ error: 'Auth check failed' });
    }
}



/* ------------------------- NOTIFICATION PIPELINE --------------------------- */
//
// The hardened POST /api/send-reminder route below composes the
// Notification_Service from the modules under backend/server/notifications/.
//
// Wiring is performed at startup (module load), BEFORE the route is mounted, so
// the Config_Loader has fully validated provider configuration before any
// request can be dispatched (Requirement 10.6).

// Requirement 10.1 / 10.6: load and validate provider configuration once at
// startup. Warnings name only environment variables / provider ids -- never
// secret values (Requirements 10.4 satisfied inside the loader).
const notifyConfig = loadProviderConfig(process.env);
for (const warning of notifyConfig.warnings) {
    console.warn(`⚠️  [notifications] ${warning}`);
}

// --- SMS transports --------------------------------------------------------
// Primary SMS transport: only built when the SMS channel is enabled in config.
let smsPrimary = null;
if (notifyConfig.smsEnabled) {
    if (notifyConfig.smsProviderId === 'fast2sms') {
        smsPrimary = createFast2SmsProvider({ apiKey: process.env.FAST2SMS_API_KEY });
    } else if (notifyConfig.smsProviderId === 'twilio' && twilioClient) {
        smsPrimary = createTwilioProvider({ twilioClient, from: process.env.TWILIO_PHONE });
    }
}

// SMS fallback: Twilio, when configured and not already the primary transport.
let smsFallback = null;
if (
    notifyConfig.smsEnabled &&
    notifyConfig.smsFallbackConfigured &&
    twilioClient &&
    notifyConfig.smsProviderId !== 'twilio'
) {
    smsFallback = createTwilioProvider({ twilioClient, from: process.env.TWILIO_PHONE });
}

// --- Email transports ------------------------------------------------------
// Primary email transport: only built when the email channel is enabled.
let emailPrimary = null;
if (notifyConfig.emailEnabled) {
    if (notifyConfig.emailProviderId === 'resend') {
        emailPrimary = createResendProvider({
            apiKey: process.env.RESEND_API_KEY,
            from: process.env.RESEND_FROM,
        });
    } else if (notifyConfig.emailProviderId === 'nodemailer') {
        emailPrimary = createNodemailerProvider({
            transporter,
            // Nodemailer authenticates as SMTP_USER. RESEND_FROM is a
            // Resend-verified domain address that this SMTP account is almost
            // certainly not authorised to send as, so it must not come first.
            from: process.env.SMTP_USER || process.env.RESEND_FROM,
        });
    }
}

// Email fallback: Nodemailer, when configured and not already the primary.
let emailFallback = null;
if (
    notifyConfig.emailEnabled &&
    notifyConfig.emailFallbackConfigured &&
    notifyConfig.emailProviderId !== 'nodemailer'
) {
    emailFallback = createNodemailerProvider({
        transporter,
        from: process.env.RESEND_FROM || process.env.SMTP_USER,
    });
}

// --- Senders, loader, record writer, and the orchestrator ------------------
// The SMS_Sender needs a primary provider; if the SMS channel is disabled (no
// primary), the service still runs (SMS is simply never a deliverable channel),
// so we pass a no-op provider that reports failure without any network call.
const smsSenderPrimary = smsPrimary || {
    id: notifyConfig.smsProviderId === 'twilio' ? 'twilio' : 'fast2sms',
    async send() {
        return { ok: false, reason: 'sms_provider_disabled' };
    },
};
const sendSms = createSmsSender({ primary: smsSenderPrimary, fallback: smsFallback || undefined });

// Email: pass the raw sendEmail export plus the provider options object; the
// service supports this via emailSenderOptions. When the email channel is
// disabled, provide a no-op primary so the sender never contacts a provider.
const emailSenderPrimary = emailPrimary || {
    id: notifyConfig.emailProviderId === 'nodemailer' ? 'nodemailer' : 'resend',
    async send() {
        return { ok: false, reason: 'email_provider_disabled' };
    },
};

// Recipient loader and record writer require the service-role client. When it
// is not configured the notification endpoint cannot function; guard so the
// module still loads (the route responds with a clear error in that case).
const recipientLoader = supabaseAdmin ? createRecipientLoader(supabaseAdmin) : null;
const recordWriter = supabaseAdmin ? createRecordWriter(supabaseAdmin) : null;

const notificationService = (recipientLoader && recordWriter)
    ? createNotificationService({
        loadRecipient: recipientLoader,
        writeRecord: recordWriter.writeRecord,
        sendSms,
        sendEmail: sendEmailRaw,
        emailSenderOptions: { primary: emailSenderPrimary, fallback: emailFallback || undefined },
        config: notifyConfig,
        frontendUrl: process.env.FRONTEND_URL,
    })
    : null;

// Auth_Middleware + Rate_Limiter for the notification endpoint.
const notifyAuthMiddleware = createAuthMiddleware(supabaseAdmin);
const notifyRateLimitMiddleware = createRateLimitMiddleware({ limiter: createRateLimiter() });

/**
 * Hardened notification endpoint.
 *
 * Pipeline: Auth_Middleware -> Rate_Limiter -> Notification_Service.
 *
 * The recipient acted upon is resolved STRICTLY from `req.recipientId` (set by
 * Auth_Middleware from the verified JWT `sub`). Any recipient/phone/email
 * identifier in the request body is ignored (Requirement 9.5).
 *
 * Response contract: 200 / 422 / 502 from the service; 401 from auth; 429 from
 * the rate limiter; 500 on an unexpected error.
 */
app.post('/api/send-reminder', notifyAuthMiddleware, notifyRateLimitMiddleware, async (req, res) => {
    if (!notificationService) {
        return res.status(503).json({ error: { code: 'notifications_unavailable' } });
    }

    try {
        // Identity comes only from the authenticated Recipient_Id (Req 9.5).
        const outcome = await notificationService.run(req.recipientId);
        return res.status(outcome.httpStatus).json(outcome.body);
    } catch (err) {
        console.error('Notification pipeline error:', err);
        return res.status(500).json({ error: { code: 'internal_error' } });
    }
});

/* --------------------------- SELF-SERVICE TEST SENDS ----------------------- */
//
// "Send test email" / "Send test SMS" in Settings.
//
// These carry the SAME protections as /api/send-reminder, and for the same
// reason: they cost real money at a provider on every call. Previously they were
// unauthenticated and took the destination address straight from the request
// body, which made them a wide-open toll-fraud endpoint - hardening only
// /api/send-reminder while leaving these open would have achieved nothing.
//
//   - Auth_Middleware  -> the caller must be signed in
//   - Rate_Limiter     -> 5 per rolling 60s, per user, shared with the reminder
//   - destination      -> ALWAYS the authenticated user's own profile
//                         (Requirement 9.5); any address in the body is ignored
//
// The send runs through the Notification_Service with `only` narrowing it to one
// channel, so a test exercises the same classification, routing, provider and
// fallback path as a real reminder. A test that used a different transport would
// not be testing anything.

/**
 * Shared handler for both test endpoints.
 * @param {'sms' | 'email'} channel
 */
function testSendHandler(channel) {
    return async function handleTestSend(req, res) {
        if (!notificationService) {
            return res.status(503).json({ error: { code: 'notifications_unavailable' } });
        }

        try {
            const outcome = await notificationService.run(req.recipientId, {
                buildMessage: buildTestMessage,
                only: channel,
                kind: 'test',
            });

            const channelResult = outcome[channel];

            if (channelResult.result === 'sent') {
                return res.json({
                    success: true,
                    channel,
                    transport: channelResult.transport ?? null,
                });
            }

            // Not sent. Surface the machine-readable reason so the UI can explain
            // WHY (SMS toggle off, no phone on file, provider not configured...)
            // instead of showing a bare failure.
            return res.status(channelResult.result === 'failed' ? 502 : 422).json({
                error: {
                    code: channelResult.result === 'failed' ? 'send_failed' : 'channel_not_deliverable',
                    channel,
                    reason: channelResult.reason ?? null,
                },
            });
        } catch (err) {
            console.error(`Test ${channel} failed:`, err);
            return res.status(500).json({ error: { code: 'internal_error' } });
        }
    };
}

app.post('/api/test-email', notifyAuthMiddleware, notifyRateLimitMiddleware, testSendHandler('email'));
app.post('/api/test-sms', notifyAuthMiddleware, notifyRateLimitMiddleware, testSendHandler('sms'));


/* ---------------------- DONATIONS AND ADMIN DASHBOARD ---------------------- */
//
// Mounted HERE, below the notification wiring, and not up with the other routes:
// the email helpers close over emailSenderPrimary / emailFallback, which are built
// at module load a few dozen lines above.
//
// Payments are verified by hand. A devotee pays into the temple's UPI ID and
// submits the UPI reference (payments/routes.js); a temple-office admin checks it
// against the bank statement and verifies or rejects it (admin/routes.js). Only
// payments/donations.js writes donations.status.

const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';
const emailTransports = { primary: emailSenderPrimary, fallback: emailFallback || undefined };

/**
 * Email the temple office about a new donation to verify.
 *
 * Reuses the Notification_Service's Email_Sender and its already-configured
 * primary/fallback transports. Fire-and-forget and never throws: an alert that
 * fails must not fail the devotee's request.
 */
function sendAdminAlert(subject, detail) {
    const to = process.env.TEMPLE_ADMIN_EMAIL || process.env.SMTP_USER;
    if (!to) {
        console.warn('⚠️  [payments] no TEMPLE_ADMIN_EMAIL/SMTP_USER set; alert not sent:', subject);
        return;
    }

    const text = Object.entries(detail ?? {})
        .map(([key, value]) => `${key}: ${value}`)
        .join('\n');

    sendEmailRaw(
        { to, subject: `[Temple donations] ${subject}`, text: text || subject },
        emailTransports,
    ).catch((err) => {
        console.error('[payments] admin alert failed:', err?.message ?? 'unknown');
    });
}

/** Email a devotee that their donation was verified or rejected. */
function sendDonorEmail(message) {
    return sendEmailRaw(message, emailTransports);
}

/**
 * Readiness: 200 only when the database answers. The uptime monitor polls this
 * every few minutes, which is also what keeps Supabase's free plan from pausing
 * the project after a quiet week. /health stays database-free for the container
 * healthcheck, so a Supabase outage does not get the container restarted.
 */
app.get('/health/ready', async (req, res) => {
    if (!supabaseAdmin) return res.status(503).json({ ok: false });
    try {
        const { error } = await supabaseAdmin.from('admin_users').select('user_id').limit(1);
        if (error) throw error;
        res.json({ ok: true });
    } catch (err) {
        console.error('Readiness check failed:', err?.code || err?.message || 'unknown');
        res.status(503).json({ ok: false });
    }
});

if (supabaseAdmin) {
    const donations = createDonationService({ supabaseAdmin });

    registerDonationRoutes(app, {
        requireAuth,
        donations,
        sendAdminAlert,
        frontendUrl: FRONTEND_URL,
    });

    registerAdminRoutes(app, {
        requireAuth,
        requireAdmin: createRequireAdmin({ supabaseAdmin }),
        donations,
        siteSettings: createSiteSettingsService({ supabaseAdmin }),
        sendDonorEmail,
        frontendUrl: FRONTEND_URL,
    });
} else {
    console.warn('⚠️  [payments] Supabase service role is not configured - donation and admin routes are not mounted.');
}

// Use environment variables for production deployment
const PORT = process.env.PORT || 3055;
const HOST = process.env.HOST || '0.0.0.0';

app.listen(PORT, HOST, () => {
    console.log(`🚀 Temple Backend READY at http://${HOST}:${PORT}`);
    console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
    console.log(`Frontend URL: ${process.env.FRONTEND_URL || 'http://localhost:5173'}`);
});
