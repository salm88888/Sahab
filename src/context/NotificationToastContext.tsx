import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Droplets,
  Truck,
  X,
} from 'lucide-react';
import { useAuth } from './AuthContext.tsx';
import { apiRequest } from '../lib/api.ts';
import { formatDateTime } from '../lib/constants.ts';

export type ToastKind = 'order' | 'delivery' | 'trip_status' | 'alert' | 'success' | 'info';

export interface TopPopupToast {
  id: string;
  title: string;
  body: string;
  kind: ToastKind;
  createdAt?: string;
  serverNotificationId?: number;
  durationMs?: number;
}

interface ServerNotificationRow {
  id: number;
  title: string;
  body: string;
  type: string;
  isRead: boolean;
  createdAt: string;
}

interface NotificationToastContextValue {
  pushToast: (toast: Omit<TopPopupToast, 'id'> & { id?: string }) => void;
  dismissToast: (id: string) => void;
  soundEnabled: boolean;
  toggleSound: () => void;
  browserPermission: NotificationPermission | 'unsupported';
  requestBrowserPermission: () => Promise<NotificationPermission | 'unsupported'>;
}

const NotificationToastContext = createContext<NotificationToastContextValue | null>(null);

const SOUND_PREF_KEY = 'miyah_notif_sound_enabled';
const MAX_VISIBLE_TOASTS = 3;
const DEFAULT_DURATION_MS = 6500;
const POLL_INTERVAL_MS = 10000;

function readSavedSoundPref(): boolean {
  try {
    const val = window.localStorage.getItem(SOUND_PREF_KEY);
    return val === null ? true : val === 'true';
  } catch {
    return true;
  }
}

function getLastSeenStorageKey(profileId: number): string {
  return `miyah_last_seen_notif_${profileId}`;
}

function readLastSeenId(profileId: number): number | null {
  try {
    const raw = window.localStorage.getItem(getLastSeenStorageKey(profileId));
    if (!raw) return null;
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function writeLastSeenId(profileId: number, id: number): void {
  try {
    window.localStorage.setItem(getLastSeenStorageKey(profileId), String(id));
  } catch {
    // ignore storage quota/privacy errors
  }
}

function normalizeServerKind(type?: string | null): ToastKind {
  if (type === 'order') return 'order';
  if (type === 'delivery') return 'delivery';
  if (type === 'trip_status') return 'trip_status';
  if (type === 'alert' || type === 'warning' || type === 'error') return 'alert';
  return 'info';
}

function getKindMeta(kind: ToastKind): {
  label: string;
  iconBgClass: string;
  iconTextClass: string;
  icon: React.ReactNode;
} {
  switch (kind) {
    case 'order':
      return {
        label: 'طلب مياه',
        iconBgClass: 'bg-sky-50',
        iconTextClass: 'text-sky-700',
        icon: <Droplets className="w-5 h-5" />,
      };
    case 'delivery':
    case 'success':
      return {
        label: kind === 'delivery' ? 'تسليم مياه' : 'تم بنجاح',
        iconBgClass: 'bg-emerald-50',
        iconTextClass: 'text-emerald-700',
        icon: <CheckCircle2 className="w-5 h-5" />,
      };
    case 'trip_status':
      return {
        label: 'حالة الرحلة',
        iconBgClass: 'bg-indigo-50',
        iconTextClass: 'text-indigo-700',
        icon: <Truck className="w-5 h-5" />,
      };
    case 'alert':
      return {
        label: 'تنبيه هام',
        iconBgClass: 'bg-rose-50',
        iconTextClass: 'text-rose-700',
        icon: <AlertTriangle className="w-5 h-5" />,
      };
    default:
      return {
        label: 'إشعار جديد',
        iconBgClass: 'bg-slate-100',
        iconTextClass: 'text-slate-700',
        icon: <Bell className="w-5 h-5" />,
      };
  }
}

function playGentleChime(): void {
  if (typeof window === 'undefined') return;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return;

  try {
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [659.25, 880]; // Pleasant E5 -> A5 chime

    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);

      gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.22);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.24);
    });

    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 600);
  } catch {
    // Autoplay blocked before user gesture — safe to ignore
  }
}

async function dispatchBrowserSystemPopup(title: string, body: string, tag: string): Promise<void> {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(title, {
          body,
          icon: '/pwa-192x192.png',
          badge: '/pwa-192x192.png',
          tag,
        });
        return;
      }
    }
    new Notification(title, {
      body,
      icon: '/pwa-192x192.png',
      tag,
    });
  } catch {
    // Ignore browser restrictions
  }
}

const TopToastCard: React.FC<{
  toast: TopPopupToast;
  reducedMotion: boolean;
  onDismiss: (id: string) => void;
  onTapRead: (toast: TopPopupToast) => void;
}> = ({ toast, reducedMotion, onDismiss, onTapRead }) => {
  const pausedRef = useRef(false);
  const meta = getKindMeta(toast.kind);
  const durationMs = toast.durationMs ?? DEFAULT_DURATION_MS;

  useEffect(() => {
    let remaining = durationMs;
    let startedAt = Date.now();
    let timerId: number | null = null;

    const schedule = () => {
      startedAt = Date.now();
      timerId = window.setTimeout(() => {
        if (!pausedRef.current) {
          onDismiss(toast.id);
        }
      }, remaining);
    };

    const tickCheck = window.setInterval(() => {
      if (pausedRef.current) {
        if (timerId !== null) {
          window.clearTimeout(timerId);
          timerId = null;
          remaining = Math.max(1200, remaining - (Date.now() - startedAt));
        }
      } else if (timerId === null) {
        schedule();
      }
    }, 250);

    schedule();
    return () => {
      if (timerId !== null) window.clearTimeout(timerId);
      window.clearInterval(tickCheck);
    };
  }, [durationMs, onDismiss, toast.id]);

  return (
    <motion.div
      layout={!reducedMotion}
      initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -24, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -20, scale: 0.98 }}
      transition={{ duration: 0.19, ease: [0.16, 1, 0.3, 1] }}
      onMouseEnter={() => {
        pausedRef.current = true;
      }}
      onMouseLeave={() => {
        pausedRef.current = false;
      }}
      role="status"
      aria-live="polite"
      className="pointer-events-auto w-full rounded-2xl border border-slate-200/90 bg-white/95 backdrop-blur-md shadow-lg shadow-slate-900/10 p-3 flex items-start gap-3 text-right"
    >
      <div
        className={`w-10 h-10 rounded-xl shrink-0 flex items-center justify-center ${meta.iconBgClass} ${meta.iconTextClass}`}
        aria-hidden="true"
      >
        {meta.icon}
      </div>

      <button
        type="button"
        onClick={() => onTapRead(toast)}
        className="flex-1 min-w-0 text-right focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 rounded-lg cursor-pointer"
      >
        <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
          <span className={`font-semibold ${meta.iconTextClass}`}>{meta.label}</span>
          {toast.createdAt && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums truncate">{formatDateTime(toast.createdAt)}</span>
            </>
          )}
        </div>
        <div className="text-sm font-bold text-slate-900 mt-0.5 leading-snug line-clamp-1">
          {toast.title}
        </div>
        <p className="text-xs text-slate-600 mt-0.5 leading-relaxed line-clamp-2">{toast.body}</p>
      </button>

      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label="إغلاق الإشعار"
        className="min-w-[44px] min-h-[44px] -m-1.5 inline-flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
      >
        <X className="w-4 h-4" />
      </button>
    </motion.div>
  );
};

export const NotificationToastProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { isAuthenticated, me, refreshMe } = useAuth();
  const reducedMotion = Boolean(useReducedMotion());

  const [toasts, setToasts] = useState<TopPopupToast[]>([]);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => readSavedSoundPref());
  const [browserPermission, setBrowserPermission] = useState<
    NotificationPermission | 'unsupported'
  >(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return Notification.permission;
  });

  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;

  const lastSeenIdRef = useRef<number | null>(null);
  const seededProfileRef = useRef<number | null>(null);
  const pollingBusyRef = useRef(false);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (input: Omit<TopPopupToast, 'id'> & { id?: string }) => {
      const id =
        input.id || `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      setToasts((prev) => {
        if (prev.some((t) => t.id === id)) return prev;
        const next: TopPopupToast[] = [{ ...input, id }, ...prev];
        return next.slice(0, MAX_VISIBLE_TOASTS);
      });

      if (soundEnabledRef.current) {
        playGentleChime();
      }
    },
    []
  );

  const toggleSound = useCallback(() => {
    setSoundEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SOUND_PREF_KEY, next ? 'true' : 'false');
      } catch {
        // ignore
      }
      if (next) {
        playGentleChime();
      }
      return next;
    });
  }, []);

  const requestBrowserPermission = useCallback(async (): Promise<
    NotificationPermission | 'unsupported'
  > => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setBrowserPermission('unsupported');
      return 'unsupported';
    }
    try {
      const result = await Notification.requestPermission();
      setBrowserPermission(result);
      if (result === 'granted') {
        pushToast({
          title: 'تم تفعيل الإشعارات المنبثقة',
          body: 'ستصلك تنبيهات فورية أعلى الشاشة عند كل طلب أو تسليم أو تحديث للرحلة.',
          kind: 'success',
          durationMs: 4500,
        });
      }
      return result;
    } catch {
      return Notification.permission;
    }
  }, [pushToast]);

  const handleTapRead = useCallback(
    async (toast: TopPopupToast) => {
      dismissToast(toast.id);
      if (toast.serverNotificationId && navigator.onLine) {
        try {
          await apiRequest(`/notifications/${toast.serverNotificationId}/read`, {
            method: 'PATCH',
          });
          await refreshMe();
        } catch {
          // ignore
        }
      }
    },
    [dismissToast, refreshMe]
  );

  // Poll server notifications so new Admin / Driver / Customer alerts pop up automatically at top of screen
  const pollNotifications = useCallback(
    async (isInitialForProfile: boolean) => {
      const profileId = me?.profile?.id;
      if (!isAuthenticated || !profileId || !navigator.onLine || pollingBusyRef.current) return;

      pollingBusyRef.current = true;
      try {
        const list = await apiRequest<ServerNotificationRow[]>('/notifications');
        if (!Array.isArray(list) || list.length === 0) return;

        const maxId = list.reduce((max, row) => (row.id > max ? row.id : max), 0);
        const storedLastSeen = lastSeenIdRef.current ?? readLastSeenId(profileId);

        if (isInitialForProfile && storedLastSeen === null) {
          // First session on this device: surface only a very recent unread alert (< 10 min) so old history doesn't flood
          const recentCutoffMs = Date.now() - 10 * 60 * 1000;
          const recentUnread = list.find(
            (n) => !n.isRead && new Date(n.createdAt).getTime() >= recentCutoffMs
          );
          if (recentUnread) {
            pushToast({
              id: `srv-notif-${recentUnread.id}`,
              title: recentUnread.title,
              body: recentUnread.body,
              kind: normalizeServerKind(recentUnread.type),
              createdAt: recentUnread.createdAt,
              serverNotificationId: recentUnread.id,
            });
          }
          lastSeenIdRef.current = maxId;
          writeLastSeenId(profileId, maxId);
          return;
        }

        const baseline = storedLastSeen ?? 0;
        const freshUnread = list
          .filter((n) => n.id > baseline && !n.isRead)
          .sort((a, b) => a.id - b.id);

        if (freshUnread.length > 0) {
          // Pop up the newest 3 unread items at top of screen
          const toShow = freshUnread.slice(-MAX_VISIBLE_TOASTS);
          toShow.forEach((n) => {
            pushToast({
              id: `srv-notif-${n.id}`,
              title: n.title,
              body: n.body,
              kind: normalizeServerKind(n.type),
              createdAt: n.createdAt,
              serverNotificationId: n.id,
            });
            if (document.visibilityState === 'hidden') {
              dispatchBrowserSystemPopup(n.title, n.body, `miyah-notif-${n.id}`);
            }
          });
          refreshMe().catch(() => {});
        }

        if (maxId > baseline) {
          lastSeenIdRef.current = maxId;
          writeLastSeenId(profileId, maxId);
        }
      } catch {
        // Silent background polling
      } finally {
        pollingBusyRef.current = false;
      }
    },
    [isAuthenticated, me?.profile?.id, pushToast, refreshMe]
  );

  // Reset per-user state on logout / user switch & start polling interval
  useEffect(() => {
    const profileId = me?.profile?.id ?? null;
    if (!isAuthenticated || !profileId) {
      lastSeenIdRef.current = null;
      seededProfileRef.current = null;
      setToasts([]);
      return;
    }

    const isInitial = seededProfileRef.current !== profileId;
    if (isInitial) {
      seededProfileRef.current = profileId;
      lastSeenIdRef.current = readLastSeenId(profileId);
      pollNotifications(true);
    }

    const intervalId = window.setInterval(() => {
      pollNotifications(false);
    }, POLL_INTERVAL_MS);

    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        pollNotifications(false);
      }
    };
    const onOnline = () => {
      pollNotifications(false);
    };

    document.addEventListener('visibilitychange', onFocusOrVisible);
    window.addEventListener('online', onOnline);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [isAuthenticated, me?.profile?.id, pollNotifications]);

  return (
    <NotificationToastContext.Provider
      value={{
        pushToast,
        dismissToast,
        soundEnabled,
        toggleSound,
        browserPermission,
        requestBrowserPermission,
      }}
    >
      {children}

      {/* Top-of-Screen Pop-up Notifications Overlay */}
      <div
        dir="rtl"
        aria-label="الإشعارات المنبثقة"
        className="fixed top-3 inset-x-3 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 z-[100] sm:w-full sm:max-w-md pointer-events-none flex flex-col gap-2 no-print"
      >
        <AnimatePresence initial={false}>
          {toasts.map((toast) => (
            <TopToastCard
              key={toast.id}
              toast={toast}
              reducedMotion={reducedMotion}
              onDismiss={dismissToast}
              onTapRead={handleTapRead}
            />
          ))}
        </AnimatePresence>
      </div>
    </NotificationToastContext.Provider>
  );
};

export function useNotifications(): NotificationToastContextValue {
  const ctx = useContext(NotificationToastContext);
  if (!ctx) {
    throw new Error('useNotifications must be used inside NotificationToastProvider');
  }
  return ctx;
}
