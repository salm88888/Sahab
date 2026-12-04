import crypto from 'crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { factorySettings } from '../db/schema.ts';
import { hashPassword, verifyPassword } from './driverAuth.ts';

export const FACTORY_FUNDAMENTALS_KEY = 'factory_fundamentals';
export const PREAPPROVED_ADMIN_EMAILS_KEY = 'preapproved_admin_emails';
export const ADMIN_RESET_PIN_HASH_KEY = 'admin_reset_pin_hash';

export interface FactoryFundamentals {
  nameAr: string;
  nameEn: string;
  location: string;
  latitude: number;
  longitude: number;
  contactPhone: string;
  currency: string;
  currencyLabel: string;
  paymentMethod: string;
  defaultTankCapacityLiters: number;
  dieselLitersPer100Km: number;
}

export const DEFAULT_FACTORY_FUNDAMENTALS: FactoryFundamentals = {
  nameAr: 'مصنع مياه السحاب',
  nameEn: 'MIYAH AL SAHAB',
  location: 'حصون آل جلال، مديرية الوادي، محافظة مأرب، اليمن',
  latitude: 15.4698503,
  longitude: 45.3636536,
  contactPhone: '',
  currency: 'YER',
  currencyLabel: 'ريال يمني',
  paymentMethod: 'نقداً عند استلام المياه',
  defaultTankCapacityLiters: 5000,
  dieselLitersPer100Km: 28,
};

export function normalizeEmail(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase();
}

export function isValidEmail(email: string): boolean {
  if (!email || email.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

async function getSettingValue(key: string): Promise<string | null> {
  const rows = await db
    .select({ settingValue: factorySettings.settingValue })
    .from(factorySettings)
    .where(eq(factorySettings.settingKey, key))
    .limit(1);
  return rows[0]?.settingValue ?? null;
}

async function upsertSettingValue(
  key: string,
  value: string,
  updatedBy?: number | null
): Promise<void> {
  await db
    .insert(factorySettings)
    .values({
      settingKey: key,
      settingValue: value,
      updatedBy: updatedBy ?? null,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: factorySettings.settingKey,
      set: {
        settingValue: value,
        updatedBy: updatedBy ?? null,
        updatedAt: new Date(),
      },
    });
}

export async function getFactoryFundamentals(): Promise<FactoryFundamentals> {
  try {
    const raw = await getSettingValue(FACTORY_FUNDAMENTALS_KEY);
    if (!raw) return { ...DEFAULT_FACTORY_FUNDAMENTALS };
    const parsed = JSON.parse(raw) as Partial<FactoryFundamentals>;
    const lat = Number(parsed.latitude);
    const lng = Number(parsed.longitude);
    const cap = Number(parsed.defaultTankCapacityLiters);
    const dieselRate = Number(parsed.dieselLitersPer100Km);

    return {
      nameAr:
        typeof parsed.nameAr === 'string' && parsed.nameAr.trim()
          ? parsed.nameAr.trim()
          : DEFAULT_FACTORY_FUNDAMENTALS.nameAr,
      nameEn:
        typeof parsed.nameEn === 'string' && parsed.nameEn.trim()
          ? parsed.nameEn.trim()
          : DEFAULT_FACTORY_FUNDAMENTALS.nameEn,
      location:
        typeof parsed.location === 'string' && parsed.location.trim()
          ? parsed.location.trim()
          : DEFAULT_FACTORY_FUNDAMENTALS.location,
      latitude:
        Number.isFinite(lat) && lat >= -90 && lat <= 90
          ? lat
          : DEFAULT_FACTORY_FUNDAMENTALS.latitude,
      longitude:
        Number.isFinite(lng) && lng >= -180 && lng <= 180
          ? lng
          : DEFAULT_FACTORY_FUNDAMENTALS.longitude,
      contactPhone:
        typeof parsed.contactPhone === 'string' ? parsed.contactPhone.trim() : '',
      currency:
        typeof parsed.currency === 'string' && parsed.currency.trim()
          ? parsed.currency.trim().toUpperCase()
          : DEFAULT_FACTORY_FUNDAMENTALS.currency,
      currencyLabel:
        typeof parsed.currencyLabel === 'string' && parsed.currencyLabel.trim()
          ? parsed.currencyLabel.trim()
          : DEFAULT_FACTORY_FUNDAMENTALS.currencyLabel,
      paymentMethod:
        typeof parsed.paymentMethod === 'string' && parsed.paymentMethod.trim()
          ? parsed.paymentMethod.trim()
          : DEFAULT_FACTORY_FUNDAMENTALS.paymentMethod,
      defaultTankCapacityLiters:
        Number.isFinite(cap) && cap >= 500 && cap <= 100000
          ? Math.round(cap)
          : DEFAULT_FACTORY_FUNDAMENTALS.defaultTankCapacityLiters,
      dieselLitersPer100Km:
        Number.isFinite(dieselRate) && dieselRate >= 5 && dieselRate <= 150
          ? Number(dieselRate.toFixed(1))
          : DEFAULT_FACTORY_FUNDAMENTALS.dieselLitersPer100Km,
    };
  } catch {
    return { ...DEFAULT_FACTORY_FUNDAMENTALS };
  }
}

export async function saveFactoryFundamentals(
  input: Partial<FactoryFundamentals>,
  updatedBy: number
): Promise<FactoryFundamentals> {
  const current = await getFactoryFundamentals();
  const next: FactoryFundamentals = {
    nameAr:
      typeof input.nameAr === 'string' && input.nameAr.trim()
        ? input.nameAr.trim().slice(0, 120)
        : current.nameAr,
    nameEn:
      typeof input.nameEn === 'string' && input.nameEn.trim()
        ? input.nameEn.trim().slice(0, 120)
        : current.nameEn,
    location:
      typeof input.location === 'string' && input.location.trim()
        ? input.location.trim().slice(0, 240)
        : current.location,
    latitude:
      input.latitude !== undefined &&
      Number.isFinite(Number(input.latitude)) &&
      Number(input.latitude) >= -90 &&
      Number(input.latitude) <= 90
        ? Number(input.latitude)
        : current.latitude,
    longitude:
      input.longitude !== undefined &&
      Number.isFinite(Number(input.longitude)) &&
      Number(input.longitude) >= -180 &&
      Number(input.longitude) <= 180
        ? Number(input.longitude)
        : current.longitude,
    contactPhone:
      input.contactPhone !== undefined
        ? String(input.contactPhone ?? '').trim().slice(0, 40)
        : current.contactPhone,
    currency:
      typeof input.currency === 'string' && input.currency.trim()
        ? input.currency.trim().toUpperCase().slice(0, 16)
        : current.currency,
    currencyLabel:
      typeof input.currencyLabel === 'string' && input.currencyLabel.trim()
        ? input.currencyLabel.trim().slice(0, 40)
        : current.currencyLabel,
    paymentMethod:
      typeof input.paymentMethod === 'string' && input.paymentMethod.trim()
        ? input.paymentMethod.trim().slice(0, 120)
        : current.paymentMethod,
    defaultTankCapacityLiters:
      input.defaultTankCapacityLiters !== undefined &&
      Number.isFinite(Number(input.defaultTankCapacityLiters)) &&
      Number(input.defaultTankCapacityLiters) >= 500 &&
      Number(input.defaultTankCapacityLiters) <= 100000
        ? Math.round(Number(input.defaultTankCapacityLiters))
        : current.defaultTankCapacityLiters,
    dieselLitersPer100Km:
      input.dieselLitersPer100Km !== undefined &&
      Number.isFinite(Number(input.dieselLitersPer100Km)) &&
      Number(input.dieselLitersPer100Km) >= 5 &&
      Number(input.dieselLitersPer100Km) <= 150
        ? Number(Number(input.dieselLitersPer100Km).toFixed(1))
        : current.dieselLitersPer100Km,
  };

  await upsertSettingValue(FACTORY_FUNDAMENTALS_KEY, JSON.stringify(next), updatedBy);
  return next;
}

export async function getPreapprovedAdminEmails(): Promise<string[]> {
  try {
    const raw = await getSettingValue(PREAPPROVED_ADMIN_EMAILS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of parsed) {
      const normalized = normalizeEmail(item);
      if (isValidEmail(normalized) && !seen.has(normalized)) {
        seen.add(normalized);
        result.push(normalized);
      }
    }
    return result;
  } catch {
    return [];
  }
}

export async function addPreapprovedAdminEmail(
  rawEmail: string,
  updatedBy: number
): Promise<string[]> {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) {
    throw new Error('البريد الإلكتروني غير صالح');
  }
  const list = await getPreapprovedAdminEmails();
  if (!list.includes(email)) {
    list.push(email);
    await upsertSettingValue(PREAPPROVED_ADMIN_EMAILS_KEY, JSON.stringify(list), updatedBy);
  }
  return list;
}

export async function removePreapprovedAdminEmail(
  rawEmail: string,
  updatedBy: number
): Promise<string[]> {
  const email = normalizeEmail(rawEmail);
  const list = await getPreapprovedAdminEmails();
  const next = list.filter((e) => e !== email);
  await upsertSettingValue(PREAPPROVED_ADMIN_EMAILS_KEY, JSON.stringify(next), updatedBy);
  return next;
}

export async function isPreapprovedAdminEmail(rawEmail: string): Promise<boolean> {
  const email = normalizeEmail(rawEmail);
  if (!email) return false;
  const list = await getPreapprovedAdminEmails();
  return list.includes(email);
}

// ==================== SECURITY RESET PIN ====================

const PIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_PIN_ATTEMPTS = 5;
const pinFailureTracker = new Map<string, { count: number; resetAt: number }>();

export function isPinRateLimited(actorKey: string): boolean {
  const rec = pinFailureTracker.get(actorKey);
  if (!rec) return false;
  if (Date.now() > rec.resetAt) {
    pinFailureTracker.delete(actorKey);
    return false;
  }
  return rec.count >= MAX_PIN_ATTEMPTS;
}

export function recordPinFailure(actorKey: string): void {
  const now = Date.now();
  const rec = pinFailureTracker.get(actorKey);
  if (!rec || now > rec.resetAt) {
    pinFailureTracker.set(actorKey, { count: 1, resetAt: now + PIN_WINDOW_MS });
  } else {
    rec.count += 1;
  }
}

export function clearPinFailures(actorKey: string): void {
  pinFailureTracker.delete(actorKey);
}

export async function getResetPinStatus(): Promise<{
  configured: boolean;
  source: 'env' | 'db' | 'none';
}> {
  const envPin = process.env.ADMIN_RESET_PIN?.trim();
  if (envPin && envPin.length >= 4) {
    return { configured: true, source: 'env' };
  }
  const storedHash = await getSettingValue(ADMIN_RESET_PIN_HASH_KEY);
  if (storedHash && storedHash.startsWith('scrypt:')) {
    return { configured: true, source: 'db' };
  }
  return { configured: false, source: 'none' };
}

export async function setResetPin(pin: string, updatedBy: number): Promise<void> {
  const trimmed = pin.trim();
  if (trimmed.length < 4 || trimmed.length > 32) {
    throw new Error('يجب أن يتكون رمز الأمان من 4 إلى 32 حرفاً أو رقماً');
  }
  const hashed = hashPassword(trimmed);
  await upsertSettingValue(ADMIN_RESET_PIN_HASH_KEY, hashed, updatedBy);
}

export async function verifyResetPin(pin: string): Promise<{
  ok: boolean;
  configured: boolean;
  source: 'env' | 'db' | 'none';
}> {
  const trimmed = pin.trim();
  const envPin = process.env.ADMIN_RESET_PIN?.trim();
  if (envPin && envPin.length >= 4) {
    const providedDigest = crypto.createHash('sha256').update(trimmed, 'utf8').digest();
    const expectedDigest = crypto.createHash('sha256').update(envPin, 'utf8').digest();
    return {
      ok: crypto.timingSafeEqual(providedDigest, expectedDigest),
      configured: true,
      source: 'env',
    };
  }

  const storedHash = await getSettingValue(ADMIN_RESET_PIN_HASH_KEY);
  if (!storedHash || !storedHash.startsWith('scrypt:')) {
    return { ok: false, configured: false, source: 'none' };
  }

  return {
    ok: verifyPassword(trimmed, storedHash),
    configured: true,
    source: 'db',
  };
}
