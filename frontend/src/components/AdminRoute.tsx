import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { ApiError, api } from '../lib/api';

type Access = 'checking' | 'allowed' | 'denied' | 'error';

/**
 * Lets only temple-office admins through. Asks the backend, which checks the
 * admin_users table, rather than trusting the AuthContext flag: that flag only
 * decides whether the Admin link is shown.
 */
export function AdminRoute({ children }: { children: React.ReactNode }) {
    const { user, loading } = useAuth();
    const { t } = useTranslation();
    const [access, setAccess] = useState<Access>('checking');
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        if (!user) return;
        let cancelled = false;
        setAccess('checking');
        api.adminMe()
            .then(() => { if (!cancelled) setAccess('allowed'); })
            .catch((err) => {
                if (cancelled) return;
                setAccess(err instanceof ApiError && (err.status === 403 || err.status === 401) ? 'denied' : 'error');
            });
        return () => { cancelled = true; };
    }, [user, attempt]);

    if (!loading && !user) return <Navigate to="/login" replace />;
    if (access === 'denied') return <Navigate to="/dashboard" replace />;

    if (access === 'error') {
        return (
            <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-orange-50 to-amber-50 p-4">
                <div className="text-center space-y-4">
                    <p className="text-gray-700">{t('adminLoadFailed')}</p>
                    <button
                        onClick={() => setAttempt((n) => n + 1)}
                        className="px-4 py-2 rounded-xl bg-orange-500 text-white font-semibold hover:bg-orange-600"
                    >
                        {t('retry')}
                    </button>
                </div>
            </div>
        );
    }

    if (loading || access === 'checking') {
        return (
            <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-orange-50 to-amber-50">
                <div className="text-center">
                    <div className="w-16 h-16 border-4 border-orange-400 border-t-transparent rounded-full animate-spin mx-auto"></div>
                    <p className="mt-4 text-gray-600">{t('checkingAccess')}</p>
                </div>
            </div>
        );
    }

    return <>{children}</>;
}
