// Site settings: temple name validation and the single-row upsert.

import { describe, it, expect } from 'vitest';
import { createSiteSettingsService, parseTempleName, TEMPLE_NAME_MAX_LENGTH } from './site-settings.js';

const ADMIN_ID = '99999999-8888-4777-8666-555555555555';
const NOW = Date.parse('2026-12-12T10:00:00Z');

/** Records the upsert and answers with what the database would return. */
function fakeSupabase({ error = null } = {}) {
    const calls = [];
    return {
        calls,
        from(table) {
            const builder = {
                upsert(row) { calls.push({ table, row }); return builder; },
                select(columns) { calls.push({ select: columns }); return builder; },
                async single() {
                    if (error) return { data: null, error };
                    const { row } = calls[0];
                    return {
                        data: { temple_name_en: row.temple_name_en, temple_name_kn: row.temple_name_kn, updated_at: row.updated_at },
                        error: null,
                    };
                },
            };
            return builder;
        },
    };
}

describe('parseTempleName', () => {
    it('trims and collapses whitespace', () => {
        expect(parseTempleName('  Sri   Ballamanja\tTemple ')).toEqual({ ok: true, value: 'Sri Ballamanja Temple' });
    });

    it('keeps Kannada, including zero-width joiners', () => {
        const name = 'ಶ್ರೀ ಬಲ್ಲಮಂಜ ದೇವಸ್ಥಾನ\u200c';
        expect(parseTempleName(name)).toEqual({ ok: true, value: name });
    });

    it('replaces control characters', () => {
        expect(parseTempleName('Sri\u0000Temple\n')).toEqual({ ok: true, value: 'Sri Temple' });
    });

    it('enforces 2 to 80 characters', () => {
        expect(parseTempleName('A')).toEqual({ ok: false });
        expect(parseTempleName('AB')).toEqual({ ok: true, value: 'AB' });
        expect(parseTempleName('x'.repeat(TEMPLE_NAME_MAX_LENGTH))).toMatchObject({ ok: true });
        expect(parseTempleName('x'.repeat(TEMPLE_NAME_MAX_LENGTH + 1))).toEqual({ ok: false });
    });

    it('requires a value unless optional', () => {
        for (const blank of [undefined, null, '', '   ']) {
            expect(parseTempleName(blank)).toEqual({ ok: false });
            expect(parseTempleName(blank, { optional: true })).toEqual({ ok: true, value: null });
        }
    });

    it('rejects anything that is not a string', () => {
        for (const bad of [42, true, ['Sri Temple'], { name: 'Sri Temple' }]) {
            expect(parseTempleName(bad)).toEqual({ ok: false });
            expect(parseTempleName(bad, { optional: true })).toEqual({ ok: false });
        }
    });
});

describe('update', () => {
    it('upserts the single row with who changed it and when', async () => {
        const supabaseAdmin = fakeSupabase();
        const service = createSiteSettingsService({ supabaseAdmin, now: () => NOW });

        const result = await service.update({ adminId: ADMIN_ID, templeNameEn: ' Sri Temple ', templeNameKn: 'ಶ್ರೀ ದೇವಸ್ಥಾನ' });

        expect(supabaseAdmin.calls[0]).toEqual({
            table: 'site_settings',
            row: {
                id: true,
                temple_name_en: 'Sri Temple',
                temple_name_kn: 'ಶ್ರೀ ದೇವಸ್ಥಾನ',
                updated_at: '2026-12-12T10:00:00.000Z',
                updated_by: ADMIN_ID,
            },
        });
        // updated_by stays out of the response, as it does for the public.
        expect(supabaseAdmin.calls[1]).toEqual({ select: 'temple_name_en, temple_name_kn, updated_at' });
        expect(result).toEqual({
            ok: true,
            settings: { temple_name_en: 'Sri Temple', temple_name_kn: 'ಶ್ರೀ ದೇವಸ್ಥಾನ', updated_at: '2026-12-12T10:00:00.000Z' },
        });
    });

    it('stores a blank Kannada name as null', async () => {
        const supabaseAdmin = fakeSupabase();
        const service = createSiteSettingsService({ supabaseAdmin });
        await service.update({ adminId: ADMIN_ID, templeNameEn: 'Sri Temple', templeNameKn: '  ' });
        expect(supabaseAdmin.calls[0].row.temple_name_kn).toBeNull();
    });

    it('says which field is invalid, before touching the database', async () => {
        const supabaseAdmin = fakeSupabase();
        const service = createSiteSettingsService({ supabaseAdmin });

        expect(await service.update({ adminId: ADMIN_ID, templeNameEn: '', templeNameKn: null }))
            .toEqual({ ok: false, code: 'invalid_temple_name', field: 'temple_name_en' });
        expect(await service.update({ adminId: ADMIN_ID, templeNameEn: 'Sri Temple', templeNameKn: 'x' }))
            .toEqual({ ok: false, code: 'invalid_temple_name', field: 'temple_name_kn' });
        expect(supabaseAdmin.calls).toHaveLength(0);
    });

    it('throws database errors', async () => {
        const supabaseAdmin = fakeSupabase({ error: { code: '42P01', message: 'relation "site_settings" does not exist' } });
        const service = createSiteSettingsService({ supabaseAdmin });
        await expect(service.update({ adminId: ADMIN_ID, templeNameEn: 'Sri Temple' })).rejects.toMatchObject({ code: '42P01' });
    });
});
