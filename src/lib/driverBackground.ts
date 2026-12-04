// Driver Background Mode utilities:
// - Background Sync API (uploads offline GPS/deliveries/customers/orders even after app close)
// - Periodic Background Sync (where supported on installed Android PWAs)
// - Screen Wake Lock API (keeps GPS active without device sleep while tracking)
// - Silent Audio + MediaSession Keep-Alive (prevents mobile browsers from freezing GPS when switching apps or locking screen)
// - Persistent Tracking Notification

const DRIVER_SYNC_TAG = 'miyah-driver-sync';
const DRIVER_PERIODIC_SYNC_TAG = 'miyah-driver-periodic-sync';
const BG_MODE_PREF_KEY = 'miyah_driver_bg_mode';

export function getSavedBackgroundMode(): boolean {
  try {
    const val = window.localStorage.getItem(BG_MODE_PREF_KEY);
    // Default ON for driver mode so background tracking & route upload stay active automatically
    return val === null ? true : val === 'true';
  } catch {
    return true;
  }
}

export function saveBackgroundMode(enabled: boolean): void {
  try {
    window.localStorage.setItem(BG_MODE_PREF_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore storage errors
  }
}

async function getServiceWorkerRegSafe(
  timeoutMs = 1200
): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing) return existing;
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), timeoutMs)),
    ]);
  } catch {
    return null;
  }
}

export async function registerDriverBackgroundSync(): Promise<boolean> {
  const reg = (await getServiceWorkerRegSafe()) as
    | (ServiceWorkerRegistration & {
        sync?: { register: (tag: string) => Promise<void> };
        periodicSync?: {
          register: (tag: string, options: { minInterval: number }) => Promise<void>;
        };
      })
    | null;
  if (!reg) return false;
  try {
    if (reg.sync) {
      await reg.sync.register(DRIVER_SYNC_TAG);
    }
    if (reg.periodicSync) {
      try {
        await reg.periodicSync.register(DRIVER_PERIODIC_SYNC_TAG, {
          minInterval: 15 * 60 * 1000,
        });
      } catch {
        // Periodic sync permission is optional and only granted on installed PWAs
      }
    }
    return Boolean(reg.sync);
  } catch {
    return false;
  }
}

export async function triggerServiceWorkerSyncNow(): Promise<void> {
  const reg = await getServiceWorkerRegSafe();
  if (!reg) return;
  try {
    reg.active?.postMessage({ type: 'TRIGGER_DRIVER_SYNC' });
  } catch {
    // ignore
  }
}

export async function showDriverTrackingNotification(body: string): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  try {
    let permission = Notification.permission;
    if (permission === 'default') {
      permission = await Notification.requestPermission();
    }
    if (permission !== 'granted') return false;

    const reg = await getServiceWorkerRegSafe();
    if (reg) {
      await reg.showNotification('مياه السحاب — تتبع مسار السائق نشط', {
        body,
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        tag: 'miyah-driver-tracking',
        silent: true,
        requireInteraction: false,
      });
      return true;
    }
  } catch {
    // ignore notification errors on unsupported browsers
  }
  return false;
}

export async function clearDriverTrackingNotification(): Promise<void> {
  const reg = await getServiceWorkerRegSafe(500);
  if (!reg) return;
  try {
    const list = await reg.getNotifications({ tag: 'miyah-driver-tracking' });
    list.forEach((n) => n.close());
  } catch {
    // ignore
  }
}

export interface WakeLockController {
  release: () => Promise<void>;
}

export async function requestScreenWakeLock(): Promise<WakeLockController | null> {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & {
    wakeLock?: {
      request: (type: 'screen') => Promise<{ release: () => Promise<void> }>;
    };
  };
  if (!nav.wakeLock) return null;
  try {
    const sentinel = await nav.wakeLock.request('screen');
    return {
      release: async () => {
        try {
          await sentinel.release();
        } catch {
          // ignore
        }
      },
    };
  } catch {
    return null;
  }
}

// Generates a tiny 1-second silent PCM WAV Blob in memory so mobile browsers keep the
// PWA tab & Geolocation watchPosition alive when the driver switches apps or locks screen.
function createSilentWavBlobUrl(): string {
  const sampleRate = 8000;
  const numSamples = sampleRate; // 1 second
  const buffer = new ArrayBuffer(44 + numSamples);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true); // 8-bit unsigned
  writeStr(36, 'data');
  view.setUint32(40, numSamples, true);
  // 128 = silence in 8-bit unsigned PCM
  for (let i = 0; i < numSamples; i++) {
    view.setUint8(44 + i, 128);
  }

  const blob = new Blob([buffer], { type: 'audio/wav' });
  return URL.createObjectURL(blob);
}

let keepAliveAudio: HTMLAudioElement | null = null;
let keepAliveBlobUrl: string | null = null;

export async function startBackgroundAudioKeepAlive(tripNumber: string): Promise<boolean> {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return false;
  try {
    if (!keepAliveBlobUrl) {
      keepAliveBlobUrl = createSilentWavBlobUrl();
    }
    if (!keepAliveAudio) {
      keepAliveAudio = new Audio(keepAliveBlobUrl);
      keepAliveAudio.loop = true;
      keepAliveAudio.volume = 0.001;
      keepAliveAudio.setAttribute('playsinline', 'true');
    }

    await keepAliveAudio.play();

    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: `تتبع مسار الرحلة #${tripNumber}`,
          artist: 'مياه السحاب — تسجيل GPS في الخلفية',
          album: 'وضع السائق النشط',
          artwork: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
        });
        navigator.mediaSession.playbackState = 'playing';
      } catch {
        // ignore MediaSession errors on older browsers
      }
    }
    return true;
  } catch {
    // Autoplay blocked until next user gesture
    return false;
  }
}

export function stopBackgroundAudioKeepAlive(): void {
  if (keepAliveAudio) {
    try {
      keepAliveAudio.pause();
      keepAliveAudio.currentTime = 0;
    } catch {
      // ignore
    }
  }
  if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
    try {
      navigator.mediaSession.playbackState = 'none';
      navigator.mediaSession.metadata = null;
    } catch {
      // ignore
    }
  }
}
