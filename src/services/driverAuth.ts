import crypto from 'crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { factorySettings } from '../db/schema.ts';

const DRIVER_TOKEN_PREFIX = 'drv.';
export const DRIVER_SESSION_COOKIE_NAME = 'miyah_driver_session';
// 30-day persistent driver session (revoked immediately if admin changes password or disables driver)
export const DRIVER_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
const DRIVER_TOKEN_TTL_MS = DRIVER_TOKEN_TTL_SECONDS * 1000;
const HMAC_KEY_SETTING = 'driver_session_hmac_key';

let cachedSigningSecret: string | null = null;
let signingSecretPromise: Promise<string> | null = null;

async function getSessionSigningSecret(): Promise<string> {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  if (cachedSigningSecret) {
    return cachedSigningSecret;
  }
  if (signingSecretPromise) {
    return signingSecretPromise;
  }

  signingSecretPromise = (async () => {
    try {
      const existing = await db
        .select({ settingValue: factorySettings.settingValue })
        .from(factorySettings)
        .where(eq(factorySettings.settingKey, HMAC_KEY_SETTING))
        .limit(1);

      if (existing[0]?.settingValue && existing[0].settingValue.length >= 32) {
        cachedSigningSecret = existing[0].settingValue;
        return cachedSigningSecret;
      }

      const generated = crypto.randomBytes(32).toString('hex');
      await db
        .insert(factorySettings)
        .values({
          settingKey: HMAC_KEY_SETTING,
          settingValue: generated,
        })
        .onConflictDoNothing({ target: factorySettings.settingKey });

      const confirmed = await db
        .select({ settingValue: factorySettings.settingValue })
        .from(factorySettings)
        .where(eq(factorySettings.settingKey, HMAC_KEY_SETTING))
        .limit(1);

      cachedSigningSecret = confirmed[0]?.settingValue || generated;
      return cachedSigningSecret;
    } catch {
      cachedSigningSecret = crypto.randomBytes(32).toString('hex');
      return cachedSigningSecret;
    } finally {
      signingSecretPromise = null;
    }
  })();

  return signingSecretPromise;
}

export interface DriverTokenPayload {
  profileId: number;
  username: string;
  pwdTs: number;
  iat: number;
  exp: number;
}

export function normalizeUsername(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase();
}

export function isValidUsername(username: string): boolean {
  // 3 to 40 non-whitespace characters (supports Latin, digits, underscores, dots, hyphens, Arabic)
  return username.length >= 3 && username.length <= 40 && !/\s/.test(username);
}

export function hashPassword(plainPassword: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plainPassword, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(plainPassword: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const derivedBuf = crypto.scryptSync(plainPassword, salt, expectedBuf.length);
  if (derivedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(derivedBuf, expectedBuf);
}

export async function signDriverToken(input: {
  profileId: number;
  username: string;
  pwdTs: number;
}): Promise<string> {
  const secret = await getSessionSigningSecret();
  const now = Date.now();
  const payload: DriverTokenPayload = {
    profileId: input.profileId,
    username: input.username,
    pwdTs: input.pwdTs,
    iat: now,
    exp: now + DRIVER_TOKEN_TTL_MS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', secret)
    .update(encodedPayload)
    .digest('base64url');
  return `${DRIVER_TOKEN_PREFIX}${encodedPayload}.${sig}`;
}

export function isDriverToken(token: string): boolean {
  return token.startsWith(DRIVER_TOKEN_PREFIX);
}

export async function verifyDriverToken(token: string): Promise<DriverTokenPayload | null> {
  if (!isDriverToken(token)) return null;
  const body = token.slice(DRIVER_TOKEN_PREFIX.length);
  const dotIdx = body.lastIndexOf('.');
  if (dotIdx <= 0) return null;

  const encodedPayload = body.slice(0, dotIdx);
  const providedSig = body.slice(dotIdx + 1);
  if (!encodedPayload || !providedSig) return null;

  const secret = await getSessionSigningSecret();
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(encodedPayload)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8')
    ) as DriverTokenPayload;
    if (
      !parsed ||
      typeof parsed.profileId !== 'number' ||
      typeof parsed.username !== 'string' ||
      typeof parsed.pwdTs !== 'number' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    if (Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookieValue(
  cookieHeader: string | undefined,
  cookieName: string
): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const part of pairs) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name === cookieName) {
      const rawVal = part.slice(eqIdx + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return null;
}

export function buildDriverSessionCookieHeader(token: string, isHttps: boolean): string {
  const base = `${DRIVER_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${DRIVER_TOKEN_TTL_SECONDS}; HttpOnly`;
  if (isHttps) {
    return `${base}; Secure; SameSite=None; Partitioned`;
  }
  return `${base}; SameSite=Lax`;
}

export function buildClearDriverCookieHeader(isHttps: boolean): string {
  const base = `${DRIVER_SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly`;
  if (isHttps) {
    return `${base}; Secure; SameSite=None; Partitioned`;
  }
  return `${base}; SameSite=Lax`;
}

// Lightweight in-memory brute-force rate limiter for driver login
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 10;
const failedAttempts = new Map<string, { count: number; resetAt: number }>();

export function isRateLimited(key: string): boolean {
  const rec = failedAttempts.get(key);
  if (!rec) return false;
  if (Date.now() > rec.resetAt) {
    failedAttempts.delete(key);
    return false;
  }
  return rec.count >= MAX_LOGIN_ATTEMPTS;
}

export function recordLoginFailure(key: string): void {
  const now = Date.now();
  const rec = failedAttempts.get(key);
  if (!rec || now > rec.resetAt) {
    failedAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    rec.count += 1;
  }
}

export function clearLoginFailures(key: string): void {
  failedAttempts.delete(key);
}
