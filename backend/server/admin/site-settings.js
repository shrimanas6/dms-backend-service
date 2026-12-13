// Site-wide settings the temple office can change from the admin dashboard.
//
// Today that is the temple name shown in the website header, footer, home page
// and browser tab, in English and (optionally) Kannada. Browsers read the
// one-row site_settings table directly (public SELECT under RLS); only this
// module writes it, through POST /api/admin/settings.
//
// Receipts and emails keep TEMPLE_NAME from payments/donations.js: a receipt
// names the issuing body, which should not change because the website title did.

export const TEMPLE_NAME_MIN_LENGTH = 2;
export const TEMPLE_NAME_MAX_LENGTH = 80;

const PUBLIC_COLUMNS = 'temple_name_en, temple_name_kn, updated_at';

/**
 * Cleans a temple name as typed by an admin: drops control characters, collapses
 * runs of whitespace and trims. Zero-width joiners, which Kannada needs, are
 * kept.
 *
 * @param {unknown} raw
 * @param {{ optional?: boolean }} [options]  optional: blank becomes null.
 * @returns {{ ok: true, value: string | null } | { ok: false }}
 */
export function parseTempleName(raw, { optional = false } = {}) {
    if (raw === undefined || raw === null) return optional ? { ok: true, value: null } : { ok: false };
    if (typeof raw !== 'string') return { ok: false };

    const text = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text) return optional ? { ok: true, value: null } : { ok: false };
    if (text.length < TEMPLE_NAME_MIN_LENGTH || text.length > TEMPLE_NAME_MAX_LENGTH) return { ok: false };
    return { ok: true, value: text };
}

/**
 * @param {object} deps
 * @param {import('@supabase/supabase-js').SupabaseClient} deps.supabaseAdmin  Service-role client.
 * @param {() => number} [deps.now]
 */
export function createSiteSettingsService({ supabaseAdmin, now = () => Date.now() }) {
    /**
     * Replace the temple name.
     *
     * @param {{ adminId: string, templeNameEn: unknown, templeNameKn: unknown }} input
     *   adminId MUST come from the verified token.
     */
    async function update({ adminId, templeNameEn, templeNameKn }) {
        const en = parseTempleName(templeNameEn);
        if (!en.ok) return { ok: false, code: 'invalid_temple_name', field: 'temple_name_en' };

        const kn = parseTempleName(templeNameKn, { optional: true });
        if (!kn.ok) return { ok: false, code: 'invalid_temple_name', field: 'temple_name_kn' };

        const { data, error } = await supabaseAdmin
            .from('site_settings')
            .upsert({
                id: true,
                temple_name_en: en.value,
                temple_name_kn: kn.value,
                updated_at: new Date(now()).toISOString(),
                updated_by: adminId,
            })
            .select(PUBLIC_COLUMNS)
            .single();

        if (error) throw error;
        return { ok: true, settings: data };
    }

    return { update };
}

export default createSiteSettingsService;
