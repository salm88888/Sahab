import { readFileSync } from 'fs';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

function resolveFirebaseProjectId(): string | undefined {
  try {
    const cfg = JSON.parse(
      readFileSync(new URL('../../firebase-applet-config.json', import.meta.url), 'utf-8')
    ) as { projectId?: string };
    if (cfg?.projectId) return cfg.projectId;
  } catch {
    // Fallback to environment variables if config file is unavailable
  }
  return process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || undefined;
}

if (!getApps().length) {
  const projectId = resolveFirebaseProjectId();
  initializeApp(projectId ? { projectId } : {});
}

export const adminAuth = getAuth();
