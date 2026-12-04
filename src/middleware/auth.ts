import type { Request, Response, NextFunction } from 'express';
import { eq, count } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db } from '../db/index.ts';
import { driverCredentials, drivers, profiles } from '../db/schema.ts';
import {
  DRIVER_SESSION_COOKIE_NAME,
  isDriverToken,
  parseCookieValue,
  verifyDriverToken,
} from '../services/driverAuth.ts';
import { isPreapprovedAdminEmail } from '../services/factorySettings.ts';

export type UserRole = 'admin' | 'driver' | 'customer';

export interface ProfileRecord {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  phone: string | null;
  role: string;
  isActive: boolean;
}

export interface AuthRequest extends Request {
  firebaseUser?: {
    uid: string;
    email?: string;
    name?: string;
  };
  profile?: ProfileRecord;
}

const BOOTSTRAP_ADMIN_EMAIL = 'salemjalaal1@gmail.com';

async function getOrCreateProfile(uid: string, email: string, name?: string): Promise<ProfileRecord> {
  try {
    const normalizedEmail = email.trim().toLowerCase();
    const isDesignatedAdmin =
      normalizedEmail === BOOTSTRAP_ADMIN_EMAIL ||
      (await isPreapprovedAdminEmail(normalizedEmail));

    const existing = await db
      .select()
      .from(profiles)
      .where(eq(profiles.uid, uid))
      .limit(1);

    if (existing.length > 0) {
      const user = existing[0];
      // Ensure bootstrap owner email or pre-approved admin email receives full admin access
      if (isDesignatedAdmin && (user.role !== 'admin' || !user.isActive)) {
        const updated = await db
          .update(profiles)
          .set({ role: 'admin', isActive: true, email, updatedAt: new Date() })
          .where(eq(profiles.id, user.id))
          .returning();
        return updated[0];
      }
      return user;
    }

    // Check if any admin exists yet; first user, owner email, or pre-approved admin becomes admin
    const adminCountRes = await db
      .select({ value: count() })
      .from(profiles)
      .where(eq(profiles.role, 'admin'));
    const hasAdmin = Number(adminCountRes[0]?.value ?? 0) > 0;
    const initialRole: UserRole = isDesignatedAdmin || !hasAdmin ? 'admin' : 'customer';

    const inserted = await db
      .insert(profiles)
      .values({
        uid,
        email,
        fullName: name?.trim() || email.split('@')[0] || 'مستخدم مياه السحاب',
        role: initialRole,
      })
      .onConflictDoUpdate({
        target: profiles.uid,
        set: {
          email,
          updatedAt: new Date(),
        },
      })
      .returning();

    return inserted[0];
  } catch (error) {
    console.error('Database profile sync failed:', error);
    throw new Error('تعذر مزامنة ملف المستخدم مع قاعدة البيانات.', { cause: error });
  }
}

function passesCookieCsrfCheck(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }
  if (req.headers['x-requested-with'] === 'XMLHttpRequest') {
    return true;
  }
  const originHeader = req.headers.origin;
  const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (originHeader && expectedHost) {
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      if (originHost === expectedHost) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const authHeader = req.headers.authorization;
  let token: string | null = null;
  let usedCookieAuth = false;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.split('Bearer ')[1];
  } else {
    const cookieToken = parseCookieValue(req.headers.cookie, DRIVER_SESSION_COOKIE_NAME);
    if (cookieToken && isDriverToken(cookieToken)) {
      token = cookieToken;
      usedCookieAuth = true;
    }
  }

  if (!token) {
    return res.status(401).json({ error: 'يرجى تسجيل الدخول للمتابعة' });
  }

  if (usedCookieAuth && !passesCookieCsrfCheck(req)) {
    return res.status(403).json({ error: 'طلب غير مصرح به' });
  }

  // 1. Admin-created Driver Username/Password Session Token (Bearer or HttpOnly Cookie)
  if (isDriverToken(token)) {
    const payload = await verifyDriverToken(token);
    if (!payload) {
      return res.status(401).json({ error: 'جلسة السائق غير صالحة أو منتهية، يرجى إعادة تسجيل الدخول' });
    }
    try {
      const rows = await db
        .select({
          profile: profiles,
          cred: driverCredentials,
        })
        .from(driverCredentials)
        .innerJoin(profiles, eq(driverCredentials.profileId, profiles.id))
        .where(eq(driverCredentials.profileId, payload.profileId))
        .limit(1);

      if (rows.length === 0) {
        return res.status(401).json({ error: 'حساب السائق غير موجود' });
      }

      const { profile, cred } = rows[0];
      if (!profile.isActive || profile.role !== 'driver') {
        return res.status(403).json({ error: 'تم تعطيل حساب السائق من قبل الإدارة' });
      }

      // Revoke old tokens immediately if admin changed the password
      if (new Date(cred.passwordUpdatedAt).getTime() !== payload.pwdTs) {
        return res.status(401).json({ error: 'تم تغيير كلمة المرور، يرجى تسجيل الدخول مجدداً' });
      }

      const drvRows = await db
        .select({ isActive: drivers.isActive })
        .from(drivers)
        .where(eq(drivers.profileId, profile.id))
        .limit(1);

      if (drvRows[0] && !drvRows[0].isActive) {
        return res.status(403).json({ error: 'تم إيقاف حساب السائق من قبل الإدارة' });
      }

      req.profile = profile;
      return next();
    } catch (error) {
      console.error('Driver token verification error:', error);
      return res.status(401).json({ error: 'تعذر التحقق من جلسة السائق' });
    }
  }

  // 2. Firebase Auth ID Token (Admin & Customer via Google Sign-In)
  try {
    const decodedToken = await adminAuth.verifyIdToken(token);
    req.firebaseUser = {
      uid: decodedToken.uid,
      email: decodedToken.email,
      name: decodedToken.name,
    };

    const profile = await getOrCreateProfile(
      decodedToken.uid,
      decodedToken.email || `${decodedToken.uid}@miyahalsahab.local`,
      decodedToken.name
    );

    if (!profile.isActive) {
      return res.status(403).json({ error: 'تم تعطيل هذا الحساب من قبل الإدارة' });
    }

    req.profile = profile;
    next();
  } catch (error) {
    console.error('Auth verification error:', error);
    return res.status(401).json({ error: 'جلسة الدخول غير صالحة أو منتهية' });
  }
};

export const requireRole = (...allowedRoles: UserRole[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.profile) {
      return res.status(401).json({ error: 'غير مصرح' });
    }
    if (!allowedRoles.includes(req.profile.role as UserRole)) {
      return res.status(403).json({ error: 'ليس لديك الصلاحية لتنفيذ هذا الإجراء' });
    }
    next();
  };
};
