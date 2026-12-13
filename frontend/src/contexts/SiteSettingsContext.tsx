import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { supabase } from '../lib/supabase';

/** The temple name as the office set it in the admin dashboard. */
export interface SiteSettings {
    temple_name_en: string;
    /** null: the English name is shown in Kannada too. */
    temple_name_kn: string | null;
}

interface SiteSettingsContextType {
    /** The temple name for the current language, ready to display. */
    templeName: string;
    /** null until loaded, or when the site_settings table is unavailable. */
    settings: SiteSettings | null;
    /** Called after the admin saves, so the header updates without a reload. */
    setSettings: (next: SiteSettings) => void;
}

const SiteSettingsContext = createContext<SiteSettingsContextType | undefined>(undefined);

/**
 * The last name seen is kept in localStorage, so a returning visitor sees the
 * current name straight away instead of the built-in one flashing first.
 */
const CACHE_KEY = 'site_settings';

function readCache(): SiteSettings | null {
    try {
        const parsed: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null');
        if (!parsed || typeof parsed !== 'object') return null;
        const { temple_name_en: en, temple_name_kn: kn } = parsed as Record<string, unknown>;
        if (typeof en !== 'string' || !en.trim()) return null;
        return { temple_name_en: en, temple_name_kn: typeof kn === 'string' && kn.trim() ? kn : null };
    } catch {
        return null;
    }
}

function writeCache(settings: SiteSettings) {
    try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(settings));
    } catch {
        /* storage full or disabled: the name still shows, it just is not cached */
    }
}

export function SiteSettingsProvider({ children }: { children: ReactNode }) {
    const { t, i18n } = useTranslation();
    const [settings, setSettingsState] = useState<SiteSettings | null>(readCache);

    const setSettings = useCallback((next: SiteSettings) => {
        setSettingsState(next);
        writeCache(next);
    }, []);

    useEffect(() => {
        let cancelled = false;
        supabase
            .from('site_settings')
            .select('temple_name_en, temple_name_kn')
            .maybeSingle()
            .then(({ data, error }) => {
                if (cancelled) return;
                // Before the migration is applied the table does not exist; the
                // built-in name from i18n keeps showing.
                if (error) {
                    console.warn('Could not load site settings:', error.message);
                    return;
                }
                if (data) setSettings({ temple_name_en: data.temple_name_en, temple_name_kn: data.temple_name_kn });
            });
        return () => {
            cancelled = true;
        };
    }, [setSettings]);

    const isKannada = (i18n.resolvedLanguage ?? i18n.language ?? '').startsWith('kn');
    const templeName =
        (isKannada ? settings?.temple_name_kn : null) || settings?.temple_name_en || t('templeName');

    useEffect(() => {
        document.title = templeName;
    }, [templeName]);

    return (
        <SiteSettingsContext.Provider value={{ templeName, settings, setSettings }}>
            {children}
        </SiteSettingsContext.Provider>
    );
}

export function useSiteSettings() {
    const context = useContext(SiteSettingsContext);
    if (!context) throw new Error('useSiteSettings must be used within a SiteSettingsProvider');
    return context;
}
