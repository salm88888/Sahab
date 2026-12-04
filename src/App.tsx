import React, { useEffect, useState } from 'react';
import {
  AppViewMode,
  AuthProvider,
  getSavedViewMode,
  getStoredViewModeOrNull,
  saveViewMode,
  useAuth,
} from './context/AuthContext.tsx';
import { NotificationToastProvider } from './context/NotificationToastContext.tsx';
import { AdminPortal } from './components/admin/AdminPortal.tsx';
import { DriverPortal } from './components/driver/DriverPortal.tsx';
import { CustomerPortal } from './components/customer/CustomerPortal.tsx';
import { OfflineIndicator, PWAInstallButton } from './components/shared/PWAInstallButton.tsx';
import {
  HiddenStaffPortalModal,
  StaffModalTab,
} from './components/shared/HiddenStaffPortalModal.tsx';
import { BRAND_ASSETS } from './lib/constants.ts';
import { driverGpsEngine } from './lib/driverGpsEngine.ts';
import { Droplets } from 'lucide-react';

const CustomerLandingScreen: React.FC<{
  onOpenHiddenStaff: (tab: StaffModalTab) => void;
}> = ({ onOpenHiddenStaff }) => {
  const { signInWithGoogle, error } = useAuth();
  const [signingIn, setSigningIn] = useState(false);
  const [logoTapCount, setLogoTapCount] = useState(0);
  const [lastLogoTapAt, setLastLogoTapAt] = useState(0);

  const handleCustomerLogin = async () => {
    setSigningIn(true);
    await signInWithGoogle();
    setSigningIn(false);
  };

  const handleLogoSecretTap = () => {
    const now = Date.now();
    const next = now - lastLogoTapAt < 2500 ? logoTapCount + 1 : 1;
    setLastLogoTapAt(now);
    if (next >= 5) {
      setLogoTapCount(0);
      onOpenHiddenStaff('admin');
    } else {
      setLogoTapCount(next);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <main className="flex-1 flex items-center justify-center p-5">
        <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-7 shadow-xs text-center space-y-6">
          <div className="flex flex-col items-center gap-3">
            <button
              type="button"
              onClick={handleLogoSecretTap}
              className="select-none cursor-default focus:outline-none"
              aria-label="مياه السحاب"
            >
              <img
                src={BRAND_ASSETS.logo}
                alt="مياه السحاب"
                referrerPolicy="no-referrer"
                className="w-16 h-16 rounded-2xl object-cover border border-slate-200"
              />
            </button>
            <div>
              <h1 className="text-2xl font-bold text-slate-900">مياه السحاب</h1>
              <p className="text-sm text-slate-500 mt-1">اطلب المياه وتابع توصيلك بسهولة</p>
            </div>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 text-right">
              {error}
            </div>
          )}

          <div className="space-y-2.5">
            <button
              type="button"
              disabled={signingIn}
              onClick={handleCustomerLogin}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-sky-700 px-5 py-3.5 text-sm font-bold text-white hover:bg-sky-800 transition-colors disabled:opacity-50 cursor-pointer"
            >
              <Droplets className="w-4 h-4" />
              {signingIn ? 'جاري الدخول...' : 'تسجيل الدخول'}
            </button>
            <div className="flex justify-center">
              <PWAInstallButton />
            </div>
          </div>
        </div>
      </main>

      {/* Discreet hidden triggers at bottom for Driver & Manager modes */}
      <footer className="py-4 px-6">
        <div className="max-w-sm mx-auto flex items-center justify-between text-[11px] text-slate-400">
          <span>مياه السحاب</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onOpenHiddenStaff('driver')}
              aria-label="وضع السائق"
              title="وضع السائق"
              className="w-3 h-3 rounded-full bg-slate-300 opacity-15 hover:opacity-80 focus:opacity-80 transition-opacity cursor-pointer"
            />
            <button
              type="button"
              onClick={() => onOpenHiddenStaff('admin')}
              aria-label="وضع المدير"
              title="وضع المدير"
              className="w-3 h-3 rounded-full bg-slate-400 opacity-15 hover:opacity-80 focus:opacity-80 transition-opacity cursor-pointer"
            />
          </div>
        </div>
      </footer>
    </div>
  );
};

const AppShell: React.FC = () => {
  const { isAuthenticated, me, loading, error, signInWithGoogle, logout } = useAuth();
  // Restore explicitly chosen view mode, or null if fresh login (so admins land directly in AdminPortal)
  const [adminViewMode, setAdminViewMode] = useState<AppViewMode | null>(() =>
    getStoredViewModeOrNull()
  );
  const [pendingAdminIntent, setPendingAdminIntent] = useState(false);
  const wasAuthenticatedRef = React.useRef(false);
  const [staffModal, setStaffModal] = useState<{ open: boolean; tab: StaffModalTab }>({
    open: false,
    tab: 'driver',
  });
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);

  const selectViewMode = (mode: AppViewMode) => {
    setAdminViewMode(mode);
    saveViewMode(mode);
  };

  useEffect(() => {
    const onQuota = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuota);
  }, []);

  // Immediately resume persisted active trip GPS recording on app launch (works even offline)
  useEffect(() => {
    if (me?.profile.role === 'driver' || (!loading && getSavedViewMode() === 'driver')) {
      driverGpsEngine.restoreIfActive().catch(() => {});
    }
  }, [me?.profile.role, loading]);

  // Desktop hidden keyboard shortcuts: Ctrl+Shift+D (Driver) / Ctrl+Shift+A (Admin)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && (e.key === 'D' || e.key === 'd')) {
        e.preventDefault();
        setStaffModal({ open: true, tab: 'driver' });
      } else if (e.ctrlKey && e.shiftKey && (e.key === 'A' || e.key === 'a')) {
        e.preventDefault();
        setStaffModal({ open: true, tab: 'admin' });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Automatically open & persist AdminPortal whenever an admin signs in (even from the Customer login screen)
  useEffect(() => {
    if (!me) return;
    if (me.profile.role === 'admin' && (pendingAdminIntent || adminViewMode === null)) {
      selectViewMode('admin');
      if (pendingAdminIntent) setPendingAdminIntent(false);
    } else if (pendingAdminIntent) {
      setPendingAdminIntent(false);
    }
  }, [pendingAdminIntent, me, adminViewMode]);

  // Reset stored mode state back to null on sign-out so the next login routes automatically by account role
  useEffect(() => {
    if (!loading) {
      if (isAuthenticated) {
        wasAuthenticatedRef.current = true;
      } else if (wasAuthenticatedRef.current) {
        wasAuthenticatedRef.current = false;
        setAdminViewMode(null);
      }
    }
  }, [isAuthenticated, loading]);

  const openHiddenStaff = (tab: StaffModalTab) => {
    setStaffModal({ open: true, tab });
  };

  const handleRequestAdminLogin = async () => {
    setPendingAdminIntent(true);
    await signInWithGoogle();
  };

  return (
    <>
      {mapsQuotaExceeded && (
        <div
          dir="ltr"
          className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm"
        >
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      {loading ? (
        <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-6 text-center">
          <img
            src={BRAND_ASSETS.logo}
            alt="مياه السحاب"
            referrerPolicy="no-referrer"
            className="w-16 h-16 rounded-2xl object-cover border border-slate-200 mb-4"
          />
          <p className="text-sm font-semibold text-slate-700">جاري تحميل تطبيق مياه السحاب...</p>
        </div>
      ) : !isAuthenticated ? (
        <CustomerLandingScreen onOpenHiddenStaff={openHiddenStaff} />
      ) : !me ? (
        <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-6 text-center space-y-4">
          <p className="text-sm font-semibold text-rose-700">
            {error || 'تعذر الاتصال بالخادم، يرجى المحاولة مرة أخرى.'}
          </p>
          <button
            type="button"
            onClick={logout}
            className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white cursor-pointer"
          >
            إعادة تسجيل الدخول
          </button>
        </div>
      ) : me.profile.role === 'admin' ? (
        (adminViewMode ?? 'admin') === 'admin' ? (
          <AdminPortal onSwitchView={selectViewMode} />
        ) : adminViewMode === 'driver' ? (
          <DriverPortal onBackToAdmin={() => selectViewMode('admin')} />
        ) : (
          <CustomerPortal onOpenHiddenStaff={openHiddenStaff} />
        )
      ) : me.profile.role === 'driver' ? (
        <DriverPortal />
      ) : (
        <CustomerPortal onOpenHiddenStaff={openHiddenStaff} />
      )}

      <HiddenStaffPortalModal
        open={staffModal.open}
        initialTab={staffModal.tab}
        onClose={() => setStaffModal((s) => ({ ...s, open: false }))}
        onEnterAdminMode={() => selectViewMode('admin')}
        onEnterDriverMode={() => selectViewMode('driver')}
        onRequestAdminLogin={handleRequestAdminLogin}
      />

      <OfflineIndicator />
    </>
  );
};

export default function App() {
  return (
    <AuthProvider>
      <NotificationToastProvider>
        <AppShell />
      </NotificationToastProvider>
    </AuthProvider>
  );
}
