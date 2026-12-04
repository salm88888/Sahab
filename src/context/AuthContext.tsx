import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, User } from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase.ts';
import {
  apiRequest,
  getDriverSessionToken,
  setDriverSessionToken,
} from '../lib/api.ts';
import { driverGpsEngine } from '../lib/driverGpsEngine.ts';
import {
  cacheDriverProfile,
  clearCachedDriverProfile,
  getCachedDriverProfile,
} from '../lib/offlineDb.ts';

export type AppViewMode = 'customer' | 'admin' | 'driver';

const PREFERRED_MODE_STORAGE_KEY = 'miyah_preferred_mode';

export function getStoredViewModeOrNull(): AppViewMode | null {
  try {
    const raw = window.localStorage.getItem(PREFERRED_MODE_STORAGE_KEY);
    if (raw === 'admin' || raw === 'driver' || raw === 'customer') {
      return raw;
    }
  } catch {
    // Ignore storage access errors in private/restricted browsers
  }
  return null;
}

export function getSavedViewMode(): AppViewMode {
  return getStoredViewModeOrNull() ?? 'customer';
}

export function saveViewMode(mode: AppViewMode): void {
  try {
    window.localStorage.setItem(PREFERRED_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage access errors
  }
}

export function clearSavedViewMode(): void {
  try {
    window.localStorage.removeItem(PREFERRED_MODE_STORAGE_KEY);
  } catch {
    // Ignore storage access errors
  }
}

export interface MePayload {
  profile: {
    id: number;
    uid: string;
    email: string;
    fullName: string;
    phone: string | null;
    role: 'admin' | 'driver' | 'customer';
    isActive: boolean;
  };
  customer: {
    id: number;
    fullName: string;
    phone: string;
    areaId: number | null;
    detailedAddress: string | null;
    latitude: number | null;
    longitude: number | null;
    tankCapacityLiters: number;
    manualTankLevelPercent: number | null;
    lastFillDate: string | null;
    lastDeliveredLiters: number | null;
    reminderIntervalDays: number | null;
    nextReminderDate: string | null;
  } | null;
  driver: {
    id: number;
    fullName: string;
    phone: string;
    licenseNumber: string | null;
    isActive: boolean;
  } | null;
  driverTanker: {
    id: number;
    name: string;
    plateNumber: string;
    capacityLiters: number;
    status: string;
  } | null;
  unreadNotifications: number;
  factory: {
    nameAr: string;
    nameEn: string;
    location: string;
    latitude: number;
    longitude: number;
    contactPhone?: string;
    currency: string;
    currencyLabel: string;
    paymentMethod: string;
    defaultTankCapacityLiters?: number;
    dieselLitersPer100Km?: number;
  };
}

interface AuthContextValue {
  firebaseUser: User | null;
  isAuthenticated: boolean;
  me: MePayload | null;
  loading: boolean;
  error: string | null;
  signInWithGoogle: () => Promise<void>;
  signInAsDriver: (username: string, password: string) => Promise<boolean>;
  logout: () => Promise<void>;
  refreshMe: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

async function clearDriverCookieOnServer(): Promise<void> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 3000);
  try {
    await fetch('/api/auth/driver-logout', {
      method: 'POST',
      credentials: 'include',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
  } catch {
    // Ignore network errors or timeouts when offline
  } finally {
    window.clearTimeout(timer);
  }
}

async function probePersistedDriverSession(): Promise<{
  me: MePayload | null;
  offline: boolean;
}> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { me: null, offline: true };
  }
  try {
    const res = await fetch('/api/me', {
      method: 'GET',
      credentials: 'include',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    if (res.status === 401 || res.status === 403) {
      return { me: null, offline: false };
    }
    if (!res.ok) {
      return { me: null, offline: true };
    }
    const data = (await res.json()) as MePayload;
    if (data?.profile?.role === 'driver') {
      await cacheDriverProfile(data).catch(() => {});
      return { me: data, offline: false };
    }
    return { me: null, offline: false };
  } catch {
    return { me: null, offline: true };
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [driverSessionActive, setDriverSessionActive] = useState(false);
  const [me, setMe] = useState<MePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loggingOutRef = useRef(false);

  const fetchMe = useCallback(async () => {
    try {
      const data = await apiRequest<MePayload>('/me');
      setMe(data);
      setError(null);
      if (data.profile.role === 'driver' || getSavedViewMode() === 'driver') {
        await cacheDriverProfile(data).catch(() => {});
      }
    } catch (err) {
      // If offline while in driver mode, preserve cached profile so driver keeps working uninterrupted
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        const cached = await getCachedDriverProfile<MePayload>().catch(() => null);
        if (cached) {
          setMe(cached);
          setDriverSessionActive(true);
          setError(null);
          return;
        }
      }
      setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات المستخدم');
      if (getDriverSessionToken()) {
        setDriverSessionToken(null);
        setDriverSessionActive(false);
        setMe(null);
      }
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const unsub = onAuthStateChanged(auth, async (user) => {
      if (cancelled) return;
      setFirebaseUser(user);
      if (user) {
        // Switching to Google account clears any previous in-memory driver session
        if (getDriverSessionToken()) {
          setDriverSessionToken(null);
          setDriverSessionActive(false);
        }
        setLoading(true);
        await fetchMe();
        if (!cancelled) setLoading(false);
      } else if (loggingOutRef.current) {
        setDriverSessionActive(false);
        setMe(null);
        setLoading(false);
      } else if (getDriverSessionToken()) {
        setLoading(false);
      } else {
        // Restore persistent HttpOnly driver session cookie automatically on app reopen (and offline fallback)
        setLoading(true);
        const probe = await probePersistedDriverSession();
        if (cancelled || loggingOutRef.current) return;
        if (probe.me) {
          setDriverSessionActive(true);
          setMe(probe.me);
          setError(null);
        } else if (probe.offline && getSavedViewMode() === 'driver') {
          const cached = await getCachedDriverProfile<MePayload>().catch(() => null);
          if (cancelled) return;
          if (cached) {
            setDriverSessionActive(true);
            setMe(cached);
            setError(null);
          } else {
            setDriverSessionActive(false);
            setMe(null);
          }
        } else {
          setDriverSessionActive(false);
          setMe(null);
        }
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [fetchMe]);

  // Silently re-validate cached offline driver session as soon as internet returns
  useEffect(() => {
    const onOnline = async () => {
      if (!driverSessionActive || firebaseUser) return;
      const probe = await probePersistedDriverSession();
      if (probe.me) {
        setMe(probe.me);
      } else if (!probe.offline && !getDriverSessionToken()) {
        setDriverSessionActive(false);
        setMe(null);
        await clearCachedDriverProfile().catch(() => {});
      }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [driverSessionActive, firebaseUser]);

  const signInWithGoogle = async () => {
    setError(null);
    try {
      // Clear any previous driver cookie before signing in with Google
      if (driverSessionActive || getDriverSessionToken()) {
        setDriverSessionToken(null);
        setDriverSessionActive(false);
        await clearDriverCookieOnServer();
        await clearCachedDriverProfile().catch(() => {});
      }
      await signInWithPopup(auth, googleAuthProvider);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إتمام تسجيل الدخول');
    }
  };

  const signInAsDriver = async (username: string, password: string): Promise<boolean> => {
    setError(null);
    try {
      // Ensure any existing Google session is signed out cleanly before driver login
      if (auth.currentUser) {
        await signOut(auth);
      }
      const res = await apiRequest<{
        token: string;
        username: string;
        fullName: string;
        role: 'driver';
      }>('/auth/driver-login', {
        method: 'POST',
        body: { username: username.trim(), password },
      });

      setDriverSessionToken(res.token);
      setDriverSessionActive(true);
      saveViewMode('driver');
      const profileData = await apiRequest<MePayload>('/me');
      setMe(profileData);
      await cacheDriverProfile(profileData).catch(() => {});
      setError(null);
      return true;
    } catch (err) {
      setDriverSessionToken(null);
      setDriverSessionActive(false);
      setMe(null);
      setError(err instanceof Error ? err.message : 'تعذر تسجيل دخول السائق');
      return false;
    }
  };

  const logout = async () => {
    loggingOutRef.current = true;
    // Immediately exit Admin/Driver/Customer mode and clear local session state
    clearSavedViewMode();
    setDriverSessionToken(null);
    setDriverSessionActive(false);
    setFirebaseUser(null);
    setMe(null);
    setError(null);
    setLoading(false);

    try {
      await Promise.allSettled([
        driverGpsEngine.stopTracking(),
        clearCachedDriverProfile(),
        clearDriverCookieOnServer(),
      ]);
      if (auth.currentUser) {
        await signOut(auth).catch(() => {});
      }
    } finally {
      loggingOutRef.current = false;
    }
  };

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        isAuthenticated: Boolean(firebaseUser || driverSessionActive),
        me,
        loading,
        error,
        signInWithGoogle,
        signInAsDriver,
        logout,
        refreshMe: fetchMe,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
