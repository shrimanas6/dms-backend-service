import { useState } from 'react';
import { AlertCircle, Loader2, Save, Type } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSiteSettings } from '../contexts/SiteSettingsContext';
import { useToast } from '../contexts/ToastContext';
import { ApiError, api } from '../lib/api';

/** Same limits as backend/server/admin/site-settings.js, which has the final say. */
const MIN_LENGTH = 2;
const MAX_LENGTH = 80;

type Field = 'temple_name_en' | 'temple_name_kn';

function isValidName(value: string, optional: boolean): boolean {
    const length = value.replace(/\s+/g, ' ').trim().length;
    if (optional && length === 0) return true;
    return length >= MIN_LENGTH && length <= MAX_LENGTH;
}

/**
 * Admin dashboard card for the temple name shown in the header, footer, home
 * page and browser tab. Saving updates this browser at once; other visitors see
 * the new name the next time they load the site.
 */
export function SiteSettingsCard() {
    const { t, i18n } = useTranslation();
    const { showToast } = useToast();
    const { settings, setSettings } = useSiteSettings();

    // Until the office has saved a name (or while it loads), start from the
    // built-in names so the fields are never blank.
    const savedEn = settings?.temple_name_en ?? i18n.getFixedT('en')('templeName');
    const savedKn = settings ? settings.temple_name_kn ?? '' : i18n.getFixedT('kn')('templeName');

    // Only what the admin has typed; null means "show what is saved".
    const [draft, setDraft] = useState<{ en: string; kn: string } | null>(null);
    const [serverError, setServerError] = useState<Field | null>(null);
    const [saving, setSaving] = useState(false);

    const en = draft?.en ?? savedEn;
    const kn = draft?.kn ?? savedKn;
    const enInvalid = serverError === 'temple_name_en' || !isValidName(en, false);
    const knInvalid = serverError === 'temple_name_kn' || !isValidName(kn, true);
    const changed = draft !== null && (draft.en !== savedEn || draft.kn !== savedKn);

    function edit(field: 'en' | 'kn', value: string) {
        setServerError(null);
        setDraft(field === 'en' ? { en: value, kn } : { en, kn: value });
    }

    async function handleSave(e: React.FormEvent) {
        e.preventDefault();
        if (!changed || enInvalid || knInvalid || saving) return;

        setSaving(true);
        try {
            const { settings: saved } = await api.adminUpdateSiteSettings({ temple_name_en: en, temple_name_kn: kn });
            setSettings({ temple_name_en: saved.temple_name_en, temple_name_kn: saved.temple_name_kn });
            setDraft(null);
            showToast(t('siteSettingsSaved'), 'success');
        } catch (err) {
            if (err instanceof ApiError && err.code === 'invalid_temple_name') {
                setServerError(err.details?.field === 'temple_name_kn' ? 'temple_name_kn' : 'temple_name_en');
            } else {
                const message = err instanceof ApiError && err.code
                    ? t(`apiError_${err.code}`, { defaultValue: err.message })
                    : t('apiError_internal_error');
                showToast(message, 'error');
            }
        } finally {
            setSaving(false);
        }
    }

    return (
        <form onSubmit={handleSave} className="bg-white rounded-xl shadow-lg border border-orange-100 p-5 md:p-6 space-y-5">
            <div>
                <h2 className="text-lg font-bold text-gray-800 flex items-center gap-2">
                    <Type className="w-5 h-5 text-orange-500" />
                    {t('siteSettingsTitle')}
                </h2>
                <p className="text-sm text-gray-500 mt-1">{t('siteSettingsDesc')}</p>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
                <NameField
                    id="temple-name-en"
                    lang="en"
                    label={t('templeNameEnglish')}
                    hint={t('templeNameLengthHint')}
                    value={en}
                    invalid={enInvalid}
                    errorText={t('apiError_invalid_temple_name')}
                    onChange={(value) => edit('en', value)}
                />
                <NameField
                    id="temple-name-kn"
                    lang="kn"
                    label={t('templeNameKannada')}
                    hint={t('templeNameKannadaHint')}
                    value={kn}
                    invalid={knInvalid}
                    errorText={t('apiError_invalid_temple_name')}
                    onChange={(value) => edit('kn', value)}
                />
            </div>

            <div className="flex justify-end">
                <button
                    type="submit"
                    disabled={!changed || enInvalid || knInvalid || saving}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl bg-gray-900 text-white text-sm font-semibold hover:bg-gray-800 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                    {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    {t('saveChanges')}
                </button>
            </div>
        </form>
    );
}

function NameField({ id, lang, label, hint, value, invalid, errorText, onChange }: {
    id: string;
    lang: string;
    label: string;
    hint: string;
    value: string;
    invalid: boolean;
    errorText: string;
    onChange: (value: string) => void;
}) {
    return (
        <div className="space-y-1.5">
            <label htmlFor={id} className="block text-sm font-semibold text-gray-700">{label}</label>
            <input
                id={id}
                type="text"
                lang={lang}
                value={value}
                maxLength={MAX_LENGTH}
                onChange={(e) => onChange(e.target.value)}
                aria-invalid={invalid}
                aria-describedby={`${id}-hint`}
                className={`w-full px-3 py-2 rounded-lg border text-sm focus:ring-2 ${
                    invalid
                        ? 'border-red-300 focus:border-red-500 focus:ring-red-100'
                        : 'border-gray-200 focus:ring-orange-100 focus:border-orange-400'
                }`}
            />
            {invalid ? (
                <p id={`${id}-hint`} className="flex items-center gap-1 text-xs text-red-600">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    {errorText}
                </p>
            ) : (
                <p id={`${id}-hint`} className="text-xs text-gray-500">{hint}</p>
            )}
        </div>
    );
}
