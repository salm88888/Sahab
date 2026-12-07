import crypto from 'crypto';
import { Router, type Response } from 'express';
import { and, asc, desc, eq, gte, ilike, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  areaPrices,
  areas,
  auditLogs,
  customerPrices,
  customers,
  deliveries,
  driverCredentials,
  drivers,
  expenses,
  factorySettings,
  gpsLogs,
  notifications,
  orders,
  payments,
  profiles,
  tankers,
  tripOrders,
  trips,
} from '../db/schema.ts';
import { type AuthRequest, requireAuth, requireRole } from '../middleware/auth.ts';
import {
  getUnifiedPricePerLiter,
  resolveEffectivePrice,
  UNIFIED_PRICE_SETTING_KEY,
} from '../services/pricing.ts';
import {
  buildClearDriverCookieHeader,
  buildDriverSessionCookieHeader,
  clearLoginFailures,
  hashPassword,
  isRateLimited,
  isValidUsername,
  normalizeUsername,
  recordLoginFailure,
  signDriverToken,
  verifyPassword,
} from '../services/driverAuth.ts';
import { getFactoryFundamentals } from '../services/factorySettings.ts';
import {
  computeRouteMetrics,
  CUSTOMER_TANK_GEOFENCE_METERS,
  extractActualTankerPoints,
  FACTORY_DEPARTURE_CONFIRM_METERS,
  FACTORY_RETURN_RADIUS_METERS,
  haversineMeters,
} from '../lib/routeMetrics.ts';
import { adminManagementRouter } from './adminManagementRoutes.ts';

export const apiRouter = Router();

export const FACTORY_INFO = {
  nameAr: 'مصنع مياه السحاب',
  nameEn: 'MIYAH AL SAHAB',
  location: 'حصون آل جلال، مديرية الوادي، محافظة مأرب، اليمن',
  latitude: 15.4698503,
  longitude: 45.3636536,
  currency: 'YER',
  currencyLabel: 'ريال يمني',
  paymentMethod: 'نقداً عند استلام المياه',
};

function generateNumber(prefix: string): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const rand = String(Math.floor(1000 + Math.random() * 9000));
  return `${prefix}-${y}${m}${d}-${rand}`;
}

async function notifyAdmins(
  title: string,
  body: string,
  type: string,
  referenceType?: string,
  referenceId?: number
) {
  try {
    const admins = await db
      .select({ id: profiles.id })
      .from(profiles)
      .where(and(eq(profiles.role, 'admin'), eq(profiles.isActive, true)));

    if (admins.length > 0) {
      await db.insert(notifications).values(
        admins.map((a) => ({
          recipientProfileId: a.id,
          title,
          body,
          type,
          referenceType,
          referenceId,
        }))
      );
    }
  } catch (err) {
    console.error('Failed to dispatch admin notifications:', err);
  }
}

async function createAudit(
  actorProfileId: number | null,
  action: string,
  entityType: string,
  entityId: number | null,
  oldValue: unknown,
  newValue: unknown,
  reason?: string
) {
  await db.insert(auditLogs).values({
    actorProfileId,
    action,
    entityType,
    entityId,
    oldValue: oldValue ?? null,
    newValue: newValue ?? null,
    reason: reason ?? null,
  });
}

function handleErr(res: Response, error: unknown, fallbackMessage: string) {
  console.error(fallbackMessage, error);
  if (error instanceof Error) {
    const knownStatus400 = [
      'لم يتم تحديد سعر',
      'يتجاوز السعة القصوى',
      'الكمية',
      'المبلغ',
      'مطلوب',
      'غير صالح',
      'لا يمكن',
      'يرجى كتابة اسم المنطقة',
      'يرجى اختيار المنطقة',
      'هذه المنطقة جديدة',
      'اسم المستخدم',
      'كلمة المرور',
    ];
    const isClientErr = knownStatus400.some((k) => error.message.includes(k));
    if (isClientErr) {
      return res.status(400).json({ error: error.message });
    }
  }
  return res.status(500).json({ error: fallbackMessage });
}

function normalizeAreaName(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .replace(/\s+/g, ' ');
}

async function resolveOrCreateArea(params: {
  areaId?: unknown;
  areaName?: unknown;
  actorProfileId: number;
  actorRole: string;
  initialPricePerLiter?: unknown;
}): Promise<{ id: number; name: string; created: boolean; currentPricePerLiter: number | null }> {
  const parsedId =
    params.areaId !== undefined && params.areaId !== null && params.areaId !== ''
      ? Number(params.areaId)
      : null;

  const trimmedName = normalizeAreaName(params.areaName);
  const priceNum =
    params.actorRole === 'admin' &&
    params.initialPricePerLiter !== undefined &&
    params.initialPricePerLiter !== null &&
    params.initialPricePerLiter !== ''
      ? Number(params.initialPricePerLiter)
      : null;

  if (priceNum !== null && (!Number.isFinite(priceNum) || priceNum <= 0)) {
    throw new Error('سعر اللتر غير صالح');
  }

  let existingArea: typeof areas.$inferSelect | null = null;

  if (parsedId && Number.isInteger(parsedId) && parsedId > 0) {
    const rows = await db.select().from(areas).where(eq(areas.id, parsedId)).limit(1);
    existingArea = rows[0] ?? null;
  }

  if (!existingArea && trimmedName) {
    if (trimmedName.length > 120) {
      throw new Error('اسم المنطقة غير صالح (الحد الأقصى 120 حرفاً)');
    }
    const rows = await db.select().from(areas).where(ilike(areas.name, trimmedName)).limit(1);
    existingArea = rows[0] ?? null;
  }

  if (existingArea) {
    // Allow admin to optionally attach a manual price if this area has none yet or explicitly provided
    if (priceNum !== null) {
      await db.transaction(async (tx) => {
        await tx
          .update(areaPrices)
          .set({ isActive: false, effectiveTo: new Date() })
          .where(and(eq(areaPrices.areaId, existingArea!.id), eq(areaPrices.isActive, true)));
        await tx.insert(areaPrices).values({
          areaId: existingArea!.id,
          pricePerLiter: priceNum.toFixed(2),
          effectiveFrom: new Date(),
          isActive: true,
          createdBy: params.actorProfileId,
        });
        await tx.insert(auditLogs).values({
          actorProfileId: params.actorProfileId,
          action: 'area_price_updated',
          entityType: 'area',
          entityId: existingArea!.id,
          newValue: { pricePerLiter: priceNum.toFixed(2) },
        });
      });
      return {
        id: existingArea.id,
        name: existingArea.name,
        created: false,
        currentPricePerLiter: priceNum,
      };
    }

    const activePrice = await db
      .select()
      .from(areaPrices)
      .where(and(eq(areaPrices.areaId, existingArea.id), eq(areaPrices.isActive, true)))
      .orderBy(desc(areaPrices.effectiveFrom))
      .limit(1);

    return {
      id: existingArea.id,
      name: existingArea.name,
      created: false,
      currentPricePerLiter: activePrice[0] ? Number(activePrice[0].pricePerLiter) : null,
    };
  }

  if (!trimmedName) {
    throw new Error('يرجى كتابة اسم المنطقة أو اختيارها من القائمة');
  }

  const created = await db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(areas)
      .values({
        name: trimmedName,
        isActive: true,
      })
      .returning();

    if (priceNum !== null) {
      await tx.insert(areaPrices).values({
        areaId: inserted.id,
        pricePerLiter: priceNum.toFixed(2),
        effectiveFrom: new Date(),
        isActive: true,
        createdBy: params.actorProfileId,
      });
    }

    await tx.insert(auditLogs).values({
      actorProfileId: params.actorProfileId,
      action: 'area_created_inline',
      entityType: 'area',
      entityId: inserted.id,
      newValue: {
        name: inserted.name,
        pricePerLiter: priceNum,
        createdByRole: params.actorRole,
      },
    });

    return inserted;
  });

  if (params.actorRole !== 'admin') {
    const unified = await getUnifiedPricePerLiter();
    if (unified.pricePerLiter === null) {
      await notifyAdmins(
        `منطقة جديدة بانتظار التسعير: ${created.name}`,
        `تم إدخال المنطقة الجديدة «${created.name}» من قبل أحد المستخدمين. يرجى تحديد السعر الموحد أو سعر اللتر من قسم المناطق والتسعير.`,
        'system',
        'area',
        created.id
      );
    }
  }

  return {
    id: created.id,
    name: created.name,
    created: true,
    currentPricePerLiter: priceNum,
  };
}

// Public factory metadata (reflects live editable factory fundamentals)
apiRouter.get('/factory-info', async (_req, res) => {
  try {
    const info = await getFactoryFundamentals();
    res.json(info);
  } catch {
    res.json(FACTORY_INFO);
  }
});

// Public Driver Username + Password Login (Admin-provisioned driver accounts)
apiRouter.post('/auth/driver-login', async (req, res) => {
  try {
    const username = normalizeUsername(req.body?.username);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!username || !password) {
      return res.status(400).json({ error: 'يرجى إدخال اسم المستخدم وكلمة المرور' });
    }

    const clientIp = String(req.headers['x-forwarded-for'] || req.ip || 'unknown')
      .split(',')[0]
      .trim();
    const rateKey = `${clientIp}:${username}`;
    if (isRateLimited(rateKey)) {
      return res
        .status(429)
        .json({ error: 'محاولات تسجيل دخول كثيرة، يرجى الانتظار بضع دقائق والمحاولة مجدداً' });
    }

    const rows = await db
      .select({
        cred: driverCredentials,
        profile: profiles,
      })
      .from(driverCredentials)
      .innerJoin(profiles, eq(driverCredentials.profileId, profiles.id))
      .where(eq(driverCredentials.username, username))
      .limit(1);

    if (rows.length === 0) {
      recordLoginFailure(rateKey);
      return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
    }

    const { cred, profile } = rows[0];
    if (!verifyPassword(password, cred.passwordHash)) {
      recordLoginFailure(rateKey);
      return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
    }

    if (!profile.isActive || profile.role !== 'driver') {
      return res.status(403).json({ error: 'تم تعطيل حساب السائق من قبل الإدارة' });
    }

    const drvRows = await db
      .select({ id: drivers.id, isActive: drivers.isActive })
      .from(drivers)
      .where(eq(drivers.profileId, profile.id))
      .limit(1);

    if (drvRows[0] && !drvRows[0].isActive) {
      return res.status(403).json({ error: 'تم إيقاف حساب السائق من قبل الإدارة' });
    }

    clearLoginFailures(rateKey);

    const token = await signDriverToken({
      profileId: profile.id,
      username: cred.username,
      pwdTs: new Date(cred.passwordUpdatedAt).getTime(),
    });

    const isHttps =
      req.secure ||
      String(req.headers['x-forwarded-proto'] || '')
        .split(',')[0]
        .trim()
        .toLowerCase() === 'https';

    res.setHeader('Set-Cookie', buildDriverSessionCookieHeader(token, isHttps));

    res.json({
      token,
      username: cred.username,
      fullName: profile.fullName,
      role: 'driver',
    });
  } catch (error) {
    handleErr(res, error, 'تعذر تسجيل دخول السائق');
  }
});

// Clear persistent driver session cookie on explicit logout or account switch
apiRouter.post('/auth/driver-logout', (req, res) => {
  const originHeader = req.headers.origin;
  const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const hasCsrfHeader = req.headers['x-requested-with'] === 'XMLHttpRequest';
  let sameOrigin = false;
  if (originHeader && expectedHost) {
    try {
      sameOrigin = new URL(originHeader).host.toLowerCase() === expectedHost;
    } catch {
      sameOrigin = false;
    }
  }
  if (!hasCsrfHeader && !sameOrigin) {
    return res.status(403).json({ error: 'طلب غير مصرح به' });
  }

  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim()
      .toLowerCase() === 'https';

  res.setHeader('Set-Cookie', buildClearDriverCookieHeader(isHttps));
  res.json({ ok: true });
});

// All remaining routes require verified Authentication (Firebase ID Token OR Driver Session Token)
apiRouter.use(requireAuth);

// ==================== CURRENT USER & NOTIFICATIONS ====================

apiRouter.get('/me', async (req: AuthRequest, res) => {
  try {
    const profile = req.profile!;
    const [customerRows, driverRows, unreadRows] = await Promise.all([
      db.select().from(customers).where(eq(customers.profileId, profile.id)).limit(1),
      db.select().from(drivers).where(eq(drivers.profileId, profile.id)).limit(1),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(notifications)
        .where(
          and(
            eq(notifications.recipientProfileId, profile.id),
            eq(notifications.isRead, false)
          )
        ),
    ]);

    let driverTanker = null;
    if (driverRows[0]) {
      const tRows = await db
        .select()
        .from(tankers)
        .where(eq(tankers.defaultDriverId, driverRows[0].id))
        .limit(1);
      driverTanker = tRows[0] ?? null;
    }

    const factoryFundamentals = await getFactoryFundamentals();

    res.json({
      profile,
      customer: customerRows[0] ?? null,
      driver: driverRows[0] ?? null,
      driverTanker,
      unreadNotifications: unreadRows[0]?.count ?? 0,
      factory: factoryFundamentals,
    });
  } catch (error) {
    handleErr(res, error, 'تعذر تحميل بيانات الحساب');
  }
});

// Mount extended admin management routes (admins by email, fundamentals, PIN reset, cascading deletes & order edit)
apiRouter.use(adminManagementRouter);

apiRouter.get('/notifications', async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.recipientProfileId, req.profile!.id))
      .orderBy(desc(notifications.createdAt))
      .limit(50);
    res.json(rows);
  } catch (error) {
    handleErr(res, error, 'تعذر تحميل الإشعارات');
  }
});

apiRouter.patch('/notifications/:id/read', async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      return res.status(400).json({ error: 'معرّف الإشعار غير صالح' });
    }
    await db
      .update(notifications)
      .set({ isRead: true })
      .where(
        and(
          eq(notifications.id, id),
          eq(notifications.recipientProfileId, req.profile!.id)
        )
      );
    res.json({ ok: true });
  } catch (error) {
    handleErr(res, error, 'تعذر تحديث حالة الإشعار');
  }
});

apiRouter.post('/notifications/read-all', async (req: AuthRequest, res) => {
  try {
    await db
      .update(notifications)
      .set({ isRead: true })
      .where(eq(notifications.recipientProfileId, req.profile!.id));
    res.json({ ok: true });
  } catch (error) {
    handleErr(res, error, 'تعذر تحديث الإشعارات');
  }
});

// ==================== CUSTOMER SELF PROFILE & TANK ====================

apiRouter.put('/me/customer-profile', async (req: AuthRequest, res) => {
  try {
    const profile = req.profile!;
    const {
      fullName,
      phone,
      areaId,
      areaName,
      detailedAddress,
      latitude,
      longitude,
      tankCapacityLiters,
      manualTankLevelPercent,
      reminderIntervalDays,
    } = req.body;

    if (!fullName || !phone || (!areaId && !normalizeAreaName(areaName))) {
      return res
        .status(400)
        .json({ error: 'الاسم الكامل ورقم الهاتف والمنطقة حقول مطلوبة' });
    }

    const resolvedArea = await resolveOrCreateArea({
      areaId,
      areaName,
      actorProfileId: profile.id,
      actorRole: profile.role,
    });

    const cap = Number(tankCapacityLiters) || 3000;
    if (cap <= 0 || cap > 200000) {
      return res.status(400).json({ error: 'سعة الخزان غير صالحة' });
    }

    const level =
      manualTankLevelPercent !== undefined && manualTankLevelPercent !== null && manualTankLevelPercent !== ''
        ? Math.max(0, Math.min(100, Number(manualTankLevelPercent)))
        : null;

    const remDays =
      reminderIntervalDays !== undefined && reminderIntervalDays !== null && reminderIntervalDays !== ''
        ? Math.max(1, Math.min(365, Number(reminderIntervalDays)))
        : null;

    const existing = await db
      .select()
      .from(customers)
      .where(eq(customers.profileId, profile.id))
      .limit(1);

    const baseDate = existing[0]?.lastFillDate ? new Date(existing[0].lastFillDate) : new Date();
    const nextReminderDate = remDays
      ? new Date(baseDate.getTime() + remDays * 24 * 60 * 60 * 1000)
      : null;

    await db
      .update(profiles)
      .set({ fullName: String(fullName).trim(), phone: String(phone).trim(), updatedAt: new Date() })
      .where(eq(profiles.id, profile.id));

    let savedCustomer;
    if (existing.length > 0) {
      const updated = await db
        .update(customers)
        .set({
          fullName: String(fullName).trim(),
          phone: String(phone).trim(),
          areaId: resolvedArea.id,
          detailedAddress: detailedAddress ? String(detailedAddress).trim() : null,
          latitude: latitude !== undefined && latitude !== null ? Number(latitude) : null,
          longitude: longitude !== undefined && longitude !== null ? Number(longitude) : null,
          tankCapacityLiters: cap,
          manualTankLevelPercent: level,
          reminderIntervalDays: remDays,
          nextReminderDate,
          updatedAt: new Date(),
        })
        .where(eq(customers.id, existing[0].id))
        .returning();
      savedCustomer = updated[0];
    } else {
      const inserted = await db
        .insert(customers)
        .values({
          profileId: profile.id,
          fullName: String(fullName).trim(),
          phone: String(phone).trim(),
          areaId: resolvedArea.id,
          detailedAddress: detailedAddress ? String(detailedAddress).trim() : null,
          latitude: latitude !== undefined && latitude !== null ? Number(latitude) : null,
          longitude: longitude !== undefined && longitude !== null ? Number(longitude) : null,
          tankCapacityLiters: cap,
          manualTankLevelPercent: level,
          reminderIntervalDays: remDays,
          nextReminderDate,
        })
        .returning();
      savedCustomer = inserted[0];
    }

    res.json({ ...savedCustomer, areaName: resolvedArea.name, areaCreated: resolvedArea.created });
  } catch (error) {
    handleErr(res, error, 'تعذر حفظ بيانات العميل');
  }
});

// ==================== AREAS & UNIFIED MANUAL PRICING ====================

apiRouter.get('/pricing/unified', async (_req, res) => {
  try {
    const unified = await getUnifiedPricePerLiter();
    res.json({
      unifiedPricePerLiter: unified.pricePerLiter,
      updatedAt: unified.updatedAt,
      currency: FACTORY_INFO.currency,
      deliveryIncluded: true,
    });
  } catch (error) {
    handleErr(res, error, 'تعذر تحميل السعر الموحد');
  }
});

apiRouter.put('/admin/pricing/unified', requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const price = Number(req.body?.pricePerLiter);
    if (!Number.isFinite(price) || price <= 0 || price > 100000) {
      return res.status(400).json({ error: 'يرجى إدخال سعر موحد صحيح للتر بالريال اليمني' });
    }

    const previous = await getUnifiedPricePerLiter();
    const now = new Date();

    await db.transaction(async (tx) => {
      await tx
        .insert(factorySettings)
        .values({
          settingKey: UNIFIED_PRICE_SETTING_KEY,
          settingValue: price.toFixed(2),
          updatedBy: req.profile!.id,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: factorySettings.settingKey,
          set: {
            settingValue: price.toFixed(2),
            updatedBy: req.profile!.id,
            updatedAt: now,
          },
        });

      await tx.insert(auditLogs).values({
        actorProfileId: req.profile!.id,
        action: 'unified_price_updated',
        entityType: 'pricing',
        entityId: null,
        oldValue: { pricePerLiter: previous.pricePerLiter },
        newValue: { pricePerLiter: price },
        reason: 'تحديث السعر الموحد للتر لجميع المناطق',
      });
    });

    res.json({
      unifiedPricePerLiter: price,
      updatedAt: now,
      currency: FACTORY_INFO.currency,
      deliveryIncluded: true,
    });
  } catch (error) {
    handleErr(res, error, 'تعذر حفظ السعر الموحد للتر');
  }
});

apiRouter.get('/areas', async (req: AuthRequest, res) => {
  try {
    const isAdmin = req.profile!.role === 'admin';
    const [areaRows, activePrices, unified] = await Promise.all([
      isAdmin
        ? db.select().from(areas).orderBy(asc(areas.name))
        : db
            .select()
            .from(areas)
            .where(eq(areas.isActive, true))
            .orderBy(asc(areas.name)),
      db
        .select()
        .from(areaPrices)
        .where(eq(areaPrices.isActive, true))
        .orderBy(desc(areaPrices.effectiveFrom)),
      getUnifiedPricePerLiter(),
    ]);

    const priceByArea = new Map<number, typeof activePrices[number]>();
    for (const p of activePrices) {
      if (!priceByArea.has(p.areaId)) {
        priceByArea.set(p.areaId, p);
      }
    }

    const result = areaRows.map((a) => ({
      ...a,
      currentPricePerLiter:
        unified.pricePerLiter !== null
          ? unified.pricePerLiter
          : priceByArea.get(a.id)
            ? Number(priceByArea.get(a.id)!.pricePerLiter)
            : null,
      isUnifiedPrice: unified.pricePerLiter !== null,
      priceEffectiveFrom:
        unified.pricePerLiter !== null
          ? unified.updatedAt
          : (priceByArea.get(a.id)?.effectiveFrom ?? null),
    }));

    res.json(result);
  } catch (error) {
    handleErr(res, error, 'تعذر تحميل قائمة المناطق');
  }
});

// Register/reuse a typed area name from dropdown/combobox
apiRouter.post('/areas/ensure', async (req: AuthRequest, res) => {
  try {
    const { name, pricePerLiter } = req.body;
    const resolved = await resolveOrCreateArea({
      areaName: name,
      actorProfileId: req.profile!.id,
      actorRole: req.profile!.role,
      initialPricePerLiter: pricePerLiter,
    });
    const unified = await getUnifiedPricePerLiter();
    res.status(resolved.created ? 201 : 200).json({
      ...resolved,
      currentPricePerLiter: unified.pricePerLiter ?? resolved.currentPricePerLiter,
    });
  } catch (error) {
    handleErr(res, error, 'تعذر حفظ اسم المنطقة');
  }
});

apiRouter.post('/admin/areas', requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const { name, description, pricePerLiter } = req.body;
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'اسم المنطقة مطلوب' });
    }
    const unified = await getUnifiedPricePerLiter();
    const hasPriceInput =
      pricePerLiter !== undefined && pricePerLiter !== null && pricePerLiter !== '';
    const price = hasPriceInput ? Number(pricePerLiter) : null;
    if (price !== null && (!Number.isFinite(price) || price <= 0)) {
      return res.status(400).json({ error: 'يرجى إدخال سعر صحيح للتر بالريال اليمني' });
    }
    if (price === null && unified.pricePerLiter === null) {
      return res
        .status(400)
        .json({ error: 'يرجى تحديد السعر الموحد للتر أولاً أو إدخال سعر للمنطقة' });
    }

    const created = await db.transaction(async (tx) => {
      const [area] = await tx
        .insert(areas)
        .values({
          name: String(name).trim(),
          description: description ? String(description).trim() : null,
          isActive: true,
        })
        .returning();

      if (price !== null) {
        await tx.insert(areaPrices).values({
          areaId: area.id,
          pricePerLiter: price.toFixed(2),
          isActive: true,
          createdBy: req.profile!.id,
        });
      }

      await tx.insert(auditLogs).values({
        actorProfileId: req.profile!.id,
        action: 'area_created',
        entityType: 'area',
        entityId: area.id,
        newValue: { name: area.name, pricePerLiter: unified.pricePerLiter ?? price },
      });

      return { ...area, currentPricePerLiter: unified.pricePerLiter ?? price };
    });

    res.status(201).json(created);
  } catch (error) {
    handleErr(res, error, 'تعذر إضافة المنطقة. تأكد من عدم تكرار اسم المنطقة');
  }
});

apiRouter.put('/admin/areas/:id', requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const areaId = Number(req.params.id);
    const { name, description, isActive, pricePerLiter } = req.body;
    if (!Number.isInteger(areaId)) {
      return res.status(400).json({ error: 'معرّف المنطقة غير صالح' });
    }

    const updated = await db.transaction(async (tx) => {
      const existing = await tx.select().from(areas).where(eq(areas.id, areaId)).limit(1);
      if (existing.length === 0) {
        throw new Error('المنطقة غير صالحة أو غير موجودة');
      }

      const [area] = await tx
        .update(areas)
        .set({
          name: name !== undefined ? String(name).trim() : existing[0].name,
          description:
            description !== undefined
              ? description
                ? String(description).trim()
                : null
              : existing[0].description,
          isActive: isActive !== undefined ? Boolean(isActive) : existing[0].isActive,
          updatedAt: new Date(),
        })
        .where(eq(areas.id, areaId))
        .returning();

      let currentPrice: number | null = null;
      if (pricePerLiter !== undefined && pricePerLiter !== null && pricePerLiter !== '') {
        const newPrice = Number(pricePerLiter);
        if (!Number.isFinite(newPrice) || newPrice <= 0) {
          throw new Error('سعر اللتر غير صالح');
        }
        const prevActive = await tx
          .select()
          .from(areaPrices)
          .where(and(eq(areaPrices.areaId, areaId), eq(areaPrices.isActive, true)));

        // Close old active price without altering historical orders
        await tx
          .update(areaPrices)
          .set({ isActive: false, effectiveTo: new Date() })
          .where(and(eq(areaPrices.areaId, areaId), eq(areaPrices.isActive, true)));

        await tx.insert(areaPrices).values({
          areaId,
          pricePerLiter: newPrice.toFixed(2),
          effectiveFrom: new Date(),
          isActive: true,
          createdBy: req.profile!.id,
        });

        await tx.insert(auditLogs).values({
          actorProfileId: req.profile!.id,
          action: 'area_price_updated',
          entityType: 'area',
          entityId: areaId,
          oldValue: { pricePerLiter: prevActive[0]?.pricePerLiter ?? null },
          newValue: { pricePerLiter: newPrice.toFixed(2) },
        });
        currentPrice = newPrice;
      }

      return { ...area, currentPricePerLiter: currentPrice };
    });

    res.json(updated);
  } catch (error) {
    handleErr(res, error, 'تعذر تحديث بيانات المنطقة');
  }
});

apiRouter.delete('/admin/areas/:id', requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const areaId = Number(req.params.id);
    if (!Number.isInteger(areaId)) {
      return res.status(400).json({ error: 'معرّف المنطقة غير صالح' });
    }

    const [custCount, orderCount] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(customers)
        .where(eq(customers.areaId, areaId)),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(orders)
        .where(eq(orders.areaId, areaId)),
    ]);

    const isReferenced = (custCount[0]?.count ?? 0) > 0 || (orderCount[0]?.count ?? 0) > 0;

    if (isReferenced) {
      // Section 6 rule: Deactivate instead of delete when linked to previous records
      await db
        .update(areas)
        .set({ isActive: false, updatedAt: new Date() })
        .where(eq(areas.id, areaId));
      await createAudit(
        req.profile!.id,
        'area_deactivated',
        'area',
        areaId,
        { isActive: true },
        { isActive: false },
        'تم تعطيل المنطقة بدلاً من حذفها لارتباطها بسجلات عملاء أو طلبات سابقة'
      );
      return res.json({
        action: 'deactivated',
        message: 'تم تعطيل المنطقة بدلاً من حذفها لوجود عملاء أو طلبات سابقة مرتبطة بها',
      });
    }

    await db.transaction(async (tx) => {
      await tx.delete(areaPrices).where(eq(areaPrices.areaId, areaId));
      await tx.delete(areas).where(eq(areas.id, areaId));
      await tx.insert(auditLogs).values({
        actorProfileId: req.profile!.id,
        action: 'area_deleted',
        entityType: 'area',
        entityId: areaId,
      });
    });

    res.json({ action: 'deleted', message: 'تم حذف المنطقة بنجاح' });
  } catch (error) {
    handleErr(res, error, 'تعذر حذف أو تعطيل المنطقة');
  }
});

// ==================== ADMIN: USERS / PROFILES ====================

apiRouter.get('/admin/profiles', requireRole('admin'), async (_req, res) => {
  try {
    const rows = await db.select().from(profiles).orderBy(desc(profiles.createdAt));
    res.json(rows);
  } catch (error) {
    handleErr(res, error, 'تعذر تحميل المستخدمين');
  }
});

apiRouter.patch('/admin/profiles/:id/role', requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const { role, isActive } = req.body;
    if (!Number.isInteger(id)) {
      return res.status(400).json({ error: 'معرّف المستخدم غير صالح' });
    }
    if (role && !['admin', 'driver', 'customer'].includes(role)) {
      return res.status(400).json({ error: 'الصلاحية غير صالحة' });
    }

    const existing = await db.select().from(profiles).where(eq(profiles.id, id)).limit(1);
    if (existing.length === 0) {
      return res.status(404).json({ error: 'المستخدم غير موجود' });
    }

    const nextRole = role ?? existing[0].role;
    const nextIsActive = isActive !== undefined ? Boolean(isActive) : existing[0].isActive;

    // Prevent demoting or disabling yourself or the last remaining active admin
    if (existing[0].role === 'admin' && (nextRole !== 'admin' || !nextIsActive)) {
      if (existing[0].id === req.profile!.id) {
        return res
          .status(400)
          .json({ error: 'لا يمكنك إزالة صلاحية المدير أو تعطيل حسابك الشخصي' });
      }
      const activeAdmins = await db
        .select({ id: profiles.id })
        .from(profiles)
        .where(and(eq(profiles.role, 'admin'), eq(profiles.isActive, true)));
      if (activeAdmins.length <= 1) {
        return res
          .status(400)
          .json({ error: 'لا يمكن إزالة آخر مدير نشط في النظام' });
      }
    }

    const [updated] = await db
      .update(profiles)
      .set({
        role: nextRole,
        isActive: nextIsActive,
        updatedAt: new Date(),
      })
      .where(eq(profiles.id, id))
      .returning();

    await createAudit(
      req.profile!.id,
      'profile_role_updated',
      'profile',
      id,
      { role: existing[0].role, isActive: existing[0].isActive },
      { role: updated.role, isActive: updated.isActive }
    );

    res.json(updated);
  } catch (error) {
    handleErr(res, error, 'تعذر تحديث صلاحيات المستخدم');
  }
});

// ==================== CUSTOMERS & SPECIAL PRICES ====================

apiRouter.get('/admin/customers', requireRole('admin'), async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const areaId = req.query.areaId ? Number(req.query.areaId) : null;

    const conditions = [];
    if (q) {
      conditions.push(
        or(ilike(customers.fullName, `%${q}%`), ilike(customers.phone, `%${q}%`))
      );
    }
    if (areaId && Number.isInteger(areaId)) {
      conditions.push(eq(customers.areaId, areaId));
    }

    const customerRows = await db
      .select({
        customer: customers,
        areaName: areas.name,
      })
      .from(customers)
      .leftJoin(areas, eq(customers.areaId, areas.id))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(customers.createdAt));

    const orderAggs = await db
      .select({
        customerId: orders.customerId,
        orderCount: sql<number>`count(*)::int`,
        totalLiters: sql<number>`coalesce(sum(${orders.deliveredLiters}), 0)::int`,
        totalAmount: sql<string>`coalesce(sum(${orders.totalAmount}), 0)::text`,
        paidAmount: sql<string>`coalesce(sum(${orders.paidAmount}), 0)::text`,
        lastOrderAt: sql<string>`max(${orders.createdAt})::text`,
      })
      .from(orders)
      .where(sql`${orders.status} NOT IN ('cancelled', 'rejected')`)
      .groupBy(orders.customerId);

    const aggByCust = new Map(orderAggs.map((a) => [a.customerId, a]));

    const now = new Date();
    const specialRows = await db
      .select()
      .from(customerPrices)
      .where(
        and(
          eq(customerPrices.isActive, true),
          lte(customerPrices.startDate, now),
          or(isNull(customerPrices.endDate), gte(customerPrices.endDate, now))
        )
      )
      .orderBy(desc(customerPrices.createdAt));

    const specialByCust = new Map<number, typeof specialRows[number]>();
    for (const sp of specialRows) {
      if (!specialByCust.has(sp.customerId)) {
        specialByCust.set(sp.customerId, sp);
      }
    }

    const list = customerRows.map(({ customer, areaName }) => {
      const agg = aggByCust.get(customer.id);
      const sp = specialByCust.get(customer.id);
      return {
        ...customer,
        areaName: areaName || 'غير محددة',
        orderCount: agg?.orderCount ?? 0,
        totalLiters: agg?.totalLiters ?? 0,
        totalAmount: Number(agg?.totalAmount ?? 0),
        paidAmount: Number(agg?.paidAmount ?? 0),
        lastOrderAt: agg?.lastOrderAt ?? null,
        activeSpecialPrice: sp
          ? {
              id: sp.id,
              pricePerLiter: Number(sp.pricePerLiter),
              startDate: sp.startDate,
              endDate: sp.endDate,
              notes: sp.notes,
            }
          : null,
      };
    });

    res.json(list);
  } catch (error) {
    handleErr(res, error, 'تعذر تحميل قائمة العملاء');
  }
});

apiRouter.post('/admin/customers', requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const {
      fullName,
      phone,
      areaId,
      areaName,
      newAreaPricePerLiter,
      detailedAddress,
      latitude,
      longitude,
      tankCapacityLiters,
      notes,
      profileId,
    } = req.body;

    if (!fullName || !phone || (!areaId && !normalizeAreaName(areaName))) {
      return res.status(400).json({ error: 'اسم العميل ورقم الهاتف والمنطقة مطلوبة' });
    }

    const resolvedArea = await resolveOrCreateArea({
      areaId,
      areaName,
      actorProfileId: req.profile!.id,
      actorRole: req.profile!.role,
      initialPricePerLiter: newAreaPricePerLiter,
    });

    const [created] = await db
      .insert(customers)
      .values({
        fullName: String(fullName).trim(),
        phone: String(phone).trim(),
        areaId: resolvedArea.id,
        detailedAddress: detailedAddress ? String(detailedAddress).trim() : null,
        latitude: latitude !== undefined && latitude !== null && latitude !== '' ? Number(latitude) : null,
        longitude: longitude !== undefined && longitude !== null && longitude !== '' ? Number(longitude) : null,
        tankCapacityLiters: Number(tankCapacityLiters) || 3000,
        notes: notes ? String(notes).trim() : null,
        profileId: profileId ? Number(profileId) : null,
      })
      .returning();

    res.status(201).json({ ...created, areaName: resolvedArea.name });
  } catch (error) {
    handleErr(res, error, 'تعذر إضافة العميل');
  }
});

apiRouter.put('/admin/customers/:id', requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const {
      fullName,
      phone,
      areaId,
      areaName,
      newAreaPricePerLiter,
      detailedAddress,
      latitude,
      longitude,
      tankCapacityLiters,
      notes,
      isActive,
    } = req.body;

    let finalAreaId: number | undefined = undefined;
    if (areaId !== undefined || normalizeAreaName(areaName)) {
      const resolvedArea = await resolveOrCreateArea({
        areaId,
        areaName,
        actorProfileId: req.profile!.id,
        actorRole: req.profile!.role,
        initialPricePerLiter: newAreaPricePerLiter,
      });
      finalAreaId = resolvedArea.id;
    }

    const [updated] = await db
      .update(customers)
      .set({
        fullName: fullName !== undefined ? String(fullName).trim() : undefined,
        phone: phone !== undefined ? String(phone).trim() : undefined,
        areaId: finalAreaId,
        detailedAddress:
          detailedAddress !== undefined
            ? detailedAddress
              ? String(detailedAddress).trim()
              : null
            : undefined,
        latitude: latitude !== undefined ? (latitude !== null && latitude !== '' ? Number(latitude) : null) : undefined,
        longitude: longitude !== undefined ? (longitude !== null && longitude !== '' ? Number(longitude) : null) : undefined,
        tankCapacityLiters: tankCapacityLiters !== undefined ? Number(tankCapacityLiters) : undefined,
        notes: notes !== undefined ? (notes ? String(notes).trim() : null) : undefined,
        isActive: isActive !== undefined ? Boolean(isActive) : undefined,
        updatedAt: new Date(),
      })
      .where(eq(customers.id, id))
      .returning();

    res.json(updated);
  } catch (error) {
    handleErr(res, error, 'تعذر تحديث بيانات العميل');
  }
});

apiRouter.post(
  '/admin/customers/:id/special-price',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const customerId = Number(req.params.id);
      const { pricePerLiter, startDate, endDate, notes } = req.body;

      const price = Number(pricePerLiter);
      if (!Number.isFinite(price) || price <= 0) {
        return res.status(400).json({ error: 'السعر الخاص غير صالح' });
      }
      const start = startDate ? new Date(startDate) : new Date();
      const end = endDate ? new Date(endDate) : null;
      if (end && end < start) {
        return res.status(400).json({ error: 'تاريخ الانتهاء يجب أن يكون بعد تاريخ البدء' });
      }

      const saved = await db.transaction(async (tx) => {
        await tx
          .update(customerPrices)
          .set({ isActive: false })
          .where(and(eq(customerPrices.customerId, customerId), eq(customerPrices.isActive, true)));

        const [sp] = await tx
          .insert(customerPrices)
          .values({
            customerId,
            pricePerLiter: price.toFixed(2),
            startDate: start,
            endDate: end,
            isActive: true,
            notes: notes ? String(notes).trim() : null,
            createdBy: req.profile!.id,
          })
          .returning();

        await tx.insert(auditLogs).values({
          actorProfileId: req.profile!.id,
          action: 'customer_special_price_set',
          entityType: 'customer',
          entityId: customerId,
          newValue: { pricePerLiter: price, startDate: start, endDate: end },
          reason: notes ?? null,
        });

        return sp;
      });

      res.status(201).json(saved);
    } catch (error) {
      handleErr(res, error, 'تعذر حفظ السعر الخاص للعميل');
    }
  }
);

apiRouter.patch(
  '/admin/customer-prices/:id/deactivate',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params.id);
      await db
        .update(customerPrices)
        .set({ isActive: false })
        .where(eq(customerPrices.id, id));
      await createAudit(
        req.profile!.id,
        'customer_special_price_deactivated',
        'customer_price',
        id,
        { isActive: true },
        { isActive: false }
      );
      res.json({ ok: true });
    } catch (error) {
      handleErr(res, error, 'تعذر إلغاء السعر الخاص');
    }
  }
);

// ==================== DRIVERS & TANKERS ====================

apiRouter.get('/admin/drivers', requireRole('admin'), async (_req, res) => {
  try {
    const driverRows = await db
      .select({
        driver: drivers,
        profileEmail: profiles.email,
        username: driverCredentials.username,
      })
      .from(drivers)
      .leftJoin(profiles, eq(drivers.profileId, profiles.id))
      .leftJoin(driverCredentials, eq(driverCredentials.profileId, profiles.id))
      .orderBy(desc(drivers.createdAt));

    const tripStats = await db
      .select({
        driverId: trips.driverId,
        tripCount: sql<number>`count(*)::int`,
        deliveredLiters: sql<number>`coalesce(sum(${trips.deliveredTotalLiters}), 0)::int`,
      })
      .from(trips)
      .where(sql`${trips.status} != 'cancelled'`)
      .groupBy(trips.driverId);

    const statsMap = new Map(tripStats.map((s) => [s.driverId, s]));

    res.json(
      driverRows.map(({ driver, profileEmail, username }) => ({
        ...driver,
        profileEmail: profileEmail ?? null,
        username: username ?? null,
        hasPasswordAccount: Boolean(username),
        tripCount: statsMap.get(driver.id)?.tripCount ?? 0,
        totalDeliveredLiters: statsMap.get(driver.id)?.deliveredLiters ?? 0,
      }))
    );
  } catch (error) {
    handleErr(res, error, 'تعذر تحميل بيانات السائقين');
  }
});

apiRouter.post('/admin/drivers', requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const { fullName, phone, licenseNumber, profileId, username: rawUsername, password } =
      req.body;
    if (!fullName || !phone) {
      return res.status(400).json({ error: 'اسم السائق ورقم الهاتف مطلوبان' });
    }

    const cleanUsername = normalizeUsername(rawUsername);
    const plainPassword = typeof password === 'string' ? password : '';

    if (cleanUsername || plainPassword) {
      if (!isValidUsername(cleanUsername)) {
        return res.status(400).json({
          error: 'اسم المستخدم يجب أن يتكون من 3 إلى 40 حرفاً بدون مسافات',
        });
      }
      if (plainPassword.length < 4) {
        return res.status(400).json({
          error: 'كلمة المرور يجب أن تتكون من 4 أحرف أو أرقام على الأقل',
        });
      }
      const dup = await db
        .select({ id: driverCredentials.id })
        .from(driverCredentials)
        .where(eq(driverCredentials.username, cleanUsername))
        .limit(1);
      if (dup.length > 0) {
        return res
          .status(400)
          .json({ error: 'اسم المستخدم مستخدم بالفعل، يرجى اختيار اسم مستخدم آخر' });
      }
    }

    const created = await db.transaction(async (tx) => {
      let linkedProfileId: number | null = profileId ? Number(profileId) : null;

      if (cleanUsername && plainPassword) {
        // Create a dedicated driver profile & scrypt-hashed login credentials
        const [newProfile] = await tx
          .insert(profiles)
          .values({
            uid: `driver_${crypto.randomUUID()}`,
            email: `${cleanUsername}@driver.miyahalsahab.local`,
            fullName: String(fullName).trim(),
            phone: String(phone).trim(),
            role: 'driver',
            isActive: true,
          })
          .returning();

        linkedProfileId = newProfile.id;

        await tx.insert(driverCredentials).values({
          profileId: newProfile.id,
          username: cleanUsername,
          passwordHash: hashPassword(plainPassword),
          passwordUpdatedAt: new Date(),
          createdBy: req.profile!.id,
        });
      } else if (linkedProfileId) {
        await tx
          .update(profiles)
          .set({ role: 'driver', updatedAt: new Date() })
          .where(and(eq(profiles.id, linkedProfileId), sql`${profiles.role} != 'admin'`));
      }

      const [driver] = await tx
        .insert(drivers)
        .values({
          fullName: String(fullName).trim(),
          phone: String(phone).trim(),
          licenseNumber: licenseNumber ? String(licenseNumber).trim() : null,
          profileId: linkedProfileId,
        })
        .returning();

      await tx.insert(auditLogs).values({
        actorProfileId: req.profile!.id,
        action: cleanUsername ? 'driver_account_created' : 'driver_created',
        entityType: 'driver',
        entityId: driver.id,
        newValue: {
          fullName: driver.fullName,
          phone: driver.phone,
          username: cleanUsername || null,
        },
      });

      return { ...driver, username: cleanUsername || null };
    });

    res.status(201).json(created);
  } catch (error) {
    handleErr(res, error, 'تعذر إضافة السائق');
  }
});

apiRouter.put('/admin/drivers/:id', requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const { fullName, phone, licenseNumber, profileId, isActive } = req.body;

    const updated = await db.transaction(async (tx) => {
      const [drv] = await tx
        .update(drivers)
        .set({
          fullName: fullName !== undefined ? String(fullName).trim() : undefined,
          phone: phone !== undefined ? String(phone).trim() : undefined,
          licenseNumber:
            licenseNumber !== undefined
              ? licenseNumber
                ? String(licenseNumber).trim()
                : null
              : undefined,
          profileId: profileId !== undefined ? (profileId ? Number(profileId) : null) : undefined,
          isActive: isActive !== undefined ? Boolean(isActive) : undefined,
          updatedAt: new Date(),
        })
        .where(eq(drivers.id, id))
        .returning();

      if (drv && drv.profileId && isActive !== undefined) {
        await tx
          .update(profiles)
          .set({ isActive: Boolean(isActive), updatedAt: new Date() })
          .where(and(eq(profiles.id, drv.profileId), sql`${profiles.role} != 'admin'`));
      }

      return drv;
    });

    res.json(updated);
  } catch (error) {
    handleErr(res, error, 'تعذر تحديث بيانات السائق');
  }
});

// Admin sets or resets username & password for an existing driver account
apiRouter.patch(
  '/admin/drivers/:id/credentials',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const driverId = Number(req.params.id);
      if (!Number.isInteger(driverId)) {
        return res.status(400).json({ error: 'معرّف السائق غير صالح' });
      }
      const cleanUsername = normalizeUsername(req.body?.username);
      const plainPassword = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!isValidUsername(cleanUsername)) {
        return res
          .status(400)
          .json({ error: 'اسم المستخدم يجب أن يتكون من 3 إلى 40 حرفاً بدون مسافات' });
      }
      if (plainPassword && plainPassword.length < 4) {
        return res
          .status(400)
          .json({ error: 'كلمة المرور يجب أن تتكون من 4 أحرف أو أرقام على الأقل' });
      }

      const existingDriver = await db
        .select()
        .from(drivers)
        .where(eq(drivers.id, driverId))
        .limit(1);
      if (existingDriver.length === 0) {
        return res.status(404).json({ error: 'السائق غير موجود' });
      }
      const drv = existingDriver[0];

      const result = await db.transaction(async (tx) => {
        let profileId = drv.profileId;
        if (!profileId) {
          if (!plainPassword) {
            throw new Error('كلمة المرور مطلوبة عند إنشاء حساب دخول جديد للسائق');
          }
          const [newProf] = await tx
            .insert(profiles)
            .values({
              uid: `driver_${crypto.randomUUID()}`,
              email: `${cleanUsername}@driver.miyahalsahab.local`,
              fullName: drv.fullName,
              phone: drv.phone,
              role: 'driver',
              isActive: drv.isActive,
            })
            .returning();
          profileId = newProf.id;
          await tx
            .update(drivers)
            .set({ profileId, updatedAt: new Date() })
            .where(eq(drivers.id, driverId));
        }

        const existingCred = await tx
          .select()
          .from(driverCredentials)
          .where(eq(driverCredentials.profileId, profileId))
          .limit(1);

        const dupUsername = await tx
          .select({ id: driverCredentials.id, profileId: driverCredentials.profileId })
          .from(driverCredentials)
          .where(eq(driverCredentials.username, cleanUsername))
          .limit(1);

        if (dupUsername.length > 0 && dupUsername[0].profileId !== profileId) {
          throw new Error('اسم المستخدم مستخدم بالفعل، يرجى اختيار اسم مستخدم آخر');
        }

        if (existingCred.length > 0) {
          await tx
            .update(driverCredentials)
            .set({
              username: cleanUsername,
              passwordHash: plainPassword
                ? hashPassword(plainPassword)
                : existingCred[0].passwordHash,
              passwordUpdatedAt: plainPassword ? new Date() : existingCred[0].passwordUpdatedAt,
              updatedAt: new Date(),
            })
            .where(eq(driverCredentials.id, existingCred[0].id));
        } else {
          if (!plainPassword) {
            throw new Error('كلمة المرور مطلوبة عند تفعيل الدخول باسم المستخدم');
          }
          await tx.insert(driverCredentials).values({
            profileId,
            username: cleanUsername,
            passwordHash: hashPassword(plainPassword),
            passwordUpdatedAt: new Date(),
            createdBy: req.profile!.id,
          });
        }

        await tx.insert(auditLogs).values({
          actorProfileId: req.profile!.id,
          action: 'driver_credentials_updated',
          entityType: 'driver',
          entityId: driverId,
          newValue: { username: cleanUsername, passwordChanged: Boolean(plainPassword) },
        });

        return { driverId, username: cleanUsername };
      });

      res.json(result);
    } catch (error) {
      handleErr(res, error, 'تعذر تحديث بيانات دخول السائق');
    }
  }
);

apiRouter.get('/admin/tankers', requireRole('admin'), async (_req, res) => {
  try {
    const tankerRows = await db
      .select({
        tanker: tankers,
        driverName: drivers.fullName,
        driverPhone: drivers.phone,
      })
      .from(tankers)
      .leftJoin(drivers, eq(tankers.defaultDriverId, drivers.id))
      .orderBy(asc(tankers.capacityLiters), asc(tankers.id));

    const tripStats = await db
      .select({
        tankerId: trips.tankerId,
        totalTrips: sql<number>`count(*)::int`,
        assignedLiters: sql<number>`coalesce(sum(${trips.assignedTotalLiters}), 0)::int`,
        deliveredLiters: sql<number>`coalesce(sum(${trips.deliveredTotalLiters}), 0)::int`,
      })
      .from(trips)
      .where(sql`${trips.status} != 'cancelled'`)
      .groupBy(trips.tankerId);

    const statsMap = new Map(tripStats.map((s) => [s.tankerId, s]));

    res.json(
      tankerRows.map(({ tanker, driverName, driverPhone }) => {
        const s = statsMap.get(tanker.id);
        const assigned = s?.assignedLiters ?? 0;
        const delivered = s?.deliveredLiters ?? 0;
        return {
          ...tanker,
          defaultDriverName: driverName ?? null,
          defaultDriverPhone: driverPhone ?? null,
          totalTrips: s?.totalTrips ?? 0,
          totalAssignedLiters: assigned,
          totalDeliveredLiters: delivered,
          totalRemainingLiters: Math.max(0, assigned - delivered),
        };
      })
    );
  } catch (error) {
    handleErr(res, error, 'تعذر تحميل بيانات الوايتات');
  }
});

apiRouter.post('/admin/tankers', requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const { name, plateNumber, capacityLiters, defaultDriverId, notes } = req.body;
    const cap = Number(capacityLiters);
    if (!name || !plateNumber || !Number.isFinite(cap) || cap <= 0) {
      return res.status(400).json({ error: 'اسم الوايت ورقم اللوحة والسعة باللتر مطلوبة' });
    }

    const [created] = await db
      .insert(tankers)
      .values({
        name: String(name).trim(),
        plateNumber: String(plateNumber).trim(),
        capacityLiters: Math.round(cap),
        defaultDriverId: defaultDriverId ? Number(defaultDriverId) : null,
        notes: notes ? String(notes).trim() : null,
      })
      .returning();

    res.status(201).json(created);
  } catch (error) {
    handleErr(res, error, 'تعذر إضافة الوايت الجديد');
  }
});

apiRouter.put('/admin/tankers/:id', requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const { name, plateNumber, capacityLiters, defaultDriverId, status, notes, isActive } =
      req.body;

    const [updated] = await db
      .update(tankers)
      .set({
        name: name !== undefined ? String(name).trim() : undefined,
        plateNumber: plateNumber !== undefined ? String(plateNumber).trim() : undefined,
        capacityLiters: capacityLiters !== undefined ? Math.round(Number(capacityLiters)) : undefined,
        defaultDriverId:
          defaultDriverId !== undefined
            ? defaultDriverId
              ? Number(defaultDriverId)
              : null
            : undefined,
        status: status !== undefined ? String(status) : undefined,
        notes: notes !== undefined ? (notes ? String(notes).trim() : null) : undefined,
        isActive: isActive !== undefined ? Boolean(isActive) : undefined,
        updatedAt: new Date(),
      })
      .where(eq(tankers.id, id))
      .returning();

    res.json(updated);
  } catch (error) {
    handleErr(res, error, 'تعذر تحديث بيانات الوايت');
  }
});

// ==================== ORDERS & PRICING QUOTE ====================

apiRouter.get('/orders/quote', async (req: AuthRequest, res) => {
  try {
    const liters = Number(req.query.liters);
    if (!Number.isFinite(liters) || liters <= 0) {
      return res.status(400).json({ error: 'يرجى تحديد كمية المياه باللتر' });
    }

    let customerId: number | null = null;
    let areaId = req.query.areaId ? Number(req.query.areaId) : null;
    const areaNameQuery = normalizeAreaName(req.query.areaName);

    if (req.profile!.role === 'admin' && req.query.customerId) {
      customerId = Number(req.query.customerId);
      if (!areaId && !areaNameQuery) {
        const c = await db
          .select()
          .from(customers)
          .where(eq(customers.id, customerId))
          .limit(1);
        areaId = c[0]?.areaId ?? null;
      }
    } else {
      const c = await db
        .select()
        .from(customers)
        .where(eq(customers.profileId, req.profile!.id))
        .limit(1);
      if (c[0]) {
        customerId = c[0].id;
        if (!areaId && !areaNameQuery) areaId = c[0].areaId ?? null;
      }
    }

    if (!areaId && areaNameQuery) {
      const foundArea = await db
        .select()
        .from(areas)
        .where(ilike(areas.name, areaNameQuery))
        .limit(1);
      if (foundArea[0]) {
        areaId = foundArea[0].id;
      }
    }

    if (!areaId && !areaNameQuery) {
      return res.status(400).json({ error: 'يرجى تحديد المنطقة أولاً' });
    }

    const resolved = await resolveEffectivePrice(customerId, areaId);
    const totalAmount = Number((liters * resolved.pricePerLiter).toFixed(2));

    res.json({
      requestedLiters: Math.round(liters),
      pricePerLiter: resolved.pricePerLiter,
      priceSource: resolved.priceSource,
      totalAmount,
      currency: FACTORY_INFO.currency,
      paymentMethod: FACTORY_INFO.paymentMethod,
      deliveryIncluded: true,
    });
  } catch (error) {
    handleErr(res, error, 'تعذر احتساب السعر');
  }
});

apiRouter.get('/orders', async (req: AuthRequest, res) => {
  try {
    const profile = req.profile!;
    const statusFilter = req.query.status ? String(req.query.status) : null;
    const areaIdFilter = req.query.areaId ? Number(req.query.areaId) : null;
    const q = String(req.query.q || '').trim();

    const conditions = [];

    if (profile.role !== 'admin') {
      // Strict data isolation: customers can ONLY view their own orders
      const cust = await db
        .select()
        .from(customers)
        .where(eq(customers.profileId, profile.id))
        .limit(1);
      if (cust.length === 0) {
        return res.json([]);
      }
      conditions.push(eq(orders.customerId, cust[0].id));
    }

    if (statusFilter && statusFilter !== 'all') {
      conditions.push(eq(orders.status, statusFilter));
    }
    if (areaIdFilter && Number.isInteger(areaIdFilter)) {
      conditions.push(eq(orders.areaId, areaIdFilter));
    }

    const rows = await db
      .select({
        order: orders,
        customerName: customers.fullName,
        customerPhone: customers.phone,
        areaName: areas.name,
      })
      .from(orders)
      .innerJoin(customers, eq(orders.customerId, customers.id))
      .innerJoin(areas, eq(orders.areaId, areas.id))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(orders.createdAt))
      .limit(200);

    const filtered = q
      ? rows.filter(
          (r) =>
            r.order.orderNumber.toLowerCase().includes(q.toLowerCase()) ||
            r.customerName.toLowerCase().includes(q.toLowerCase()) ||
            r.customerPhone.includes(q) ||
            r.areaName.toLowerCase().includes(q.toLowerCase())
        )
      : rows;

    res.json(
      filtered.map((r) => ({
        ...r.order,
        pricePerLiter: Number(r.order.pricePerLiter),
        totalAmount: Number(r.order.totalAmount),
        paidAmount: Number(r.order.paidAmount),
        remainingAmount: Math.max(
          0,
          Number(r.order.totalAmount) - Number(r.order.paidAmount)
        ),
        customerName: r.customerName,
        customerPhone: r.customerPhone,
        areaName: r.areaName,
      }))
    );
  } catch (error) {
    handleErr(res, error, 'تعذر تحميل الطلبات');
  }
});

apiRouter.post('/orders', async (req: AuthRequest, res) => {
  try {
    const profile = req.profile!;
    const {
      customerId: requestedCustomerId,
      areaId: requestedAreaId,
      areaName: requestedAreaName,
      newAreaPricePerLiter,
      requestedLiters,
      deliveryAddress,
      deliveryLat,
      deliveryLng,
      customerNotes,
      clientRequestId,
    } = req.body;

    // Idempotency guard against duplicate submissions on weak internet
    if (clientRequestId) {
      const existingDup = await db
        .select()
        .from(orders)
        .where(eq(orders.clientRequestId, String(clientRequestId)))
        .limit(1);
      if (existingDup.length > 0) {
        return res.status(200).json(existingDup[0]);
      }
    }

    const liters = Math.round(Number(requestedLiters));
    if (!Number.isFinite(liters) || liters < 100 || liters > 100000) {
      return res.status(400).json({ error: 'الكمية المطلوبة غير صالحة (الحد الأدنى 100 لتر)' });
    }

    let customer;
    if ((profile.role === 'admin' || profile.role === 'driver') && requestedCustomerId) {
      const cRows = await db
        .select()
        .from(customers)
        .where(eq(customers.id, Number(requestedCustomerId)))
        .limit(1);
      customer = cRows[0];
    } else {
      const cRows = await db
        .select()
        .from(customers)
        .where(eq(customers.profileId, profile.id))
        .limit(1);
      customer = cRows[0];
    }

    if (!customer) {
      return res.status(400).json({ error: 'يرجى استكمال ملف العميل أولاً قبل إرسال الطلب' });
    }

    let areaId: number | null = requestedAreaId ? Number(requestedAreaId) : null;
    if (!areaId && normalizeAreaName(requestedAreaName)) {
      const resolvedArea = await resolveOrCreateArea({
        areaName: requestedAreaName,
        actorProfileId: profile.id,
        actorRole: profile.role,
        initialPricePerLiter: newAreaPricePerLiter,
      });
      areaId = resolvedArea.id;
    } else if (areaId && profile.role === 'admin' && newAreaPricePerLiter) {
      await resolveOrCreateArea({
        areaId,
        actorProfileId: profile.id,
        actorRole: profile.role,
        initialPricePerLiter: newAreaPricePerLiter,
      });
    } else if (!areaId) {
      areaId = customer.areaId;
    }

    if (!areaId) {
      return res.status(400).json({ error: 'يرجى اختيار المنطقة أو كتابتها' });
    }

    // Server-side authoritative pricing (customer CANNOT modify price)
    const resolved = await resolveEffectivePrice(customer.id, areaId);
    const totalAmount = Number((liters * resolved.pricePerLiter).toFixed(2));
    const finalAddress =
      (deliveryAddress && String(deliveryAddress).trim()) ||
      customer.detailedAddress ||
      'عنوان التوصيل المسجل';

    const [created] = await db
      .insert(orders)
      .values({
        orderNumber: generateNumber('MS'),
        clientRequestId: clientRequestId ? String(clientRequestId) : null,
        customerId: customer.id,
        areaId,
        requestedLiters: liters,
        deliveredLiters: 0,
        remainingLiters: liters,
        pricePerLiter: resolved.pricePerLiter.toFixed(2),
        priceSource: resolved.priceSource,
        totalAmount: totalAmount.toFixed(2),
        paidAmount: '0',
        deliveryAddress: finalAddress,
        deliveryLat:
          deliveryLat !== undefined && deliveryLat !== null
            ? Number(deliveryLat)
            : customer.latitude,
        deliveryLng:
          deliveryLng !== undefined && deliveryLng !== null
            ? Number(deliveryLng)
            : customer.longitude,
        customerNotes: customerNotes ? String(customerNotes).trim() : null,
        status: 'new',
        paymentMethod: 'cash_on_delivery',
        createdBy: profile.id,
      })
      .returning();

    const createdByLabel =
      profile.role === 'driver' ? ` (بواسطة السائق ${profile.fullName})` : '';
    await notifyAdmins(
      `طلب مياه جديد #${created.orderNumber}`,
      `العميل ${customer.fullName} طلب ${liters.toLocaleString('en-US')} لتر بإجمالي ${totalAmount.toLocaleString('en-US')} ريال يمني${createdByLabel}`,
      'order_status',
      'order',
      created.id
    );

    res.status(201).json({
      ...created,
      pricePerLiter: Number(created.pricePerLiter),
      totalAmount: Number(created.totalAmount),
      paidAmount: Number(created.paidAmount),
    });
  } catch (error) {
    handleErr(res, error, 'تعذر إنشاء الطلب');
  }
});

apiRouter.patch(
  '/admin/orders/:id/status',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const orderId = Number(req.params.id);
      const { status, rejectionReason } = req.body;
      const validStatuses = [
        'new',
        'under_review',
        'approved',
        'assigned',
        'in_transit',
        'partially_delivered',
        'delivered',
        'cancelled',
        'rejected',
      ];
      if (!validStatuses.includes(status)) {
        return res.status(400).json({ error: 'حالة الطلب غير صالحة' });
      }
      if (status === 'rejected' && (!rejectionReason || !String(rejectionReason).trim())) {
        return res.status(400).json({ error: 'يرجى توضيح سبب رفض الطلب' });
      }

      const existing = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
      if (existing.length === 0) {
        return res.status(404).json({ error: 'الطلب غير موجود' });
      }

      const [updated] = await db
        .update(orders)
        .set({
          status,
          rejectionReason:
            status === 'rejected' ? String(rejectionReason).trim() : existing[0].rejectionReason,
          approvedBy: status === 'approved' ? req.profile!.id : existing[0].approvedBy,
          updatedAt: new Date(),
        })
        .where(eq(orders.id, orderId))
        .returning();

      await createAudit(
        req.profile!.id,
        'order_status_changed',
        'order',
        orderId,
        { status: existing[0].status },
        { status },
        rejectionReason ?? undefined
      );

      // Notify customer if linked to a profile
      const cust = await db
        .select()
        .from(customers)
        .where(eq(customers.id, existing[0].customerId))
        .limit(1);
      if (cust[0]?.profileId) {
        await db.insert(notifications).values({
          recipientProfileId: cust[0].profileId,
          title: `تحديث حالة الطلب #${existing[0].orderNumber}`,
          body:
            status === 'rejected'
              ? `تم رفض الطلب. السبب: ${rejectionReason}`
              : `تم تغيير حالة طلبك إلى: ${status}`,
          type: 'order_status',
          referenceType: 'order',
          referenceId: orderId,
        });
      }

      res.json(updated);
    } catch (error) {
      handleErr(res, error, 'تعذر تحديث حالة الطلب');
    }
  }
);

apiRouter.patch(
  '/admin/orders/:id/quantity',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const orderId = Number(req.params.id);
      const newLiters = Math.round(Number(req.body.requestedLiters));
      if (!Number.isFinite(newLiters) || newLiters < 100) {
        return res.status(400).json({ error: 'الكمية غير صالحة' });
      }

      const existing = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
      if (existing.length === 0) {
        return res.status(404).json({ error: 'الطلب غير موجود' });
      }
      if (!['new', 'under_review'].includes(existing[0].status)) {
        return res
          .status(400)
          .json({ error: 'لا يمكن تعديل الكمية إلا قبل اعتماد الطلب' });
      }

      const pricePerLiter = Number(existing[0].pricePerLiter);
      const totalAmount = Number((newLiters * pricePerLiter).toFixed(2));

      const [updated] = await db
        .update(orders)
        .set({
          requestedLiters: newLiters,
          remainingLiters: newLiters,
          totalAmount: totalAmount.toFixed(2),
          updatedAt: new Date(),
        })
        .where(eq(orders.id, orderId))
        .returning();

      await createAudit(
        req.profile!.id,
        'order_quantity_edited',
        'order',
        orderId,
        { requestedLiters: existing[0].requestedLiters, totalAmount: existing[0].totalAmount },
        { requestedLiters: newLiters, totalAmount: totalAmount.toFixed(2) }
      );

      res.json(updated);
    } catch (error) {
      handleErr(res, error, 'تعذر تعديل كمية الطلب');
    }
  }
);

// Section 10: Documented financial price correction (Admin-only with mandatory reason & audit trail)
apiRouter.post(
  '/admin/orders/:id/price-correction',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const orderId = Number(req.params.id);
      const { newPricePerLiter, reason } = req.body;
      const price = Number(newPricePerLiter);
      if (!Number.isFinite(price) || price <= 0) {
        return res.status(400).json({ error: 'السعر الجديد غير صالح' });
      }
      if (!reason || String(reason).trim().length < 4) {
        return res
          .status(400)
          .json({ error: 'يجب إدخال سبب واضح وموثق للتصحيح المالي' });
      }

      const existing = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
      if (existing.length === 0) {
        return res.status(404).json({ error: 'الطلب غير موجود' });
      }

      const newTotal = Number((existing[0].requestedLiters * price).toFixed(2));

      const [updated] = await db.transaction(async (tx) => {
        const resRow = await tx
          .update(orders)
          .set({
            pricePerLiter: price.toFixed(2),
            totalAmount: newTotal.toFixed(2),
            updatedAt: new Date(),
          })
          .where(eq(orders.id, orderId))
          .returning();

        await tx.insert(auditLogs).values({
          actorProfileId: req.profile!.id,
          action: 'financial_price_correction',
          entityType: 'order',
          entityId: orderId,
          oldValue: {
            pricePerLiter: existing[0].pricePerLiter,
            totalAmount: existing[0].totalAmount,
          },
          newValue: {
            pricePerLiter: price.toFixed(2),
            totalAmount: newTotal.toFixed(2),
          },
          reason: String(reason).trim(),
        });

        return resRow;
      });

      res.json(updated);
    } catch (error) {
      handleErr(res, error, 'تعذر تنفيذ التصحيح المالي');
    }
  }
);

// ==================== TRIPS, CAPACITY CHECK & APPROVAL ====================

apiRouter.get('/trips', async (req: AuthRequest, res) => {
  try {
    const profile = req.profile!;
    const conditions = [];

    if (profile.role === 'driver') {
      const drv = await db
        .select()
        .from(drivers)
        .where(eq(drivers.profileId, profile.id))
        .limit(1);
      if (drv.length === 0) {
        return res.json([]);
      }
      conditions.push(eq(trips.driverId, drv[0].id));
    } else if (profile.role === 'customer') {
      return res.status(403).json({ error: 'غير مصرح للزبون بعرض جدول الرحلات' });
    }

    const tripRows = await db
      .select({
        trip: trips,
        tankerName: tankers.name,
        tankerCapacity: tankers.capacityLiters,
        tankerPlate: tankers.plateNumber,
        driverName: drivers.fullName,
        driverPhone: drivers.phone,
      })
      .from(trips)
      .innerJoin(tankers, eq(trips.tankerId, tankers.id))
      .innerJoin(drivers, eq(trips.driverId, drivers.id))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(trips.createdAt))
      .limit(100);

    const tripIds = tripRows.map((t) => t.trip.id);
    let toRows: Array<{
      tripOrder: typeof tripOrders.$inferSelect;
      orderNumber: string;
      requestedLiters: number;
      deliveredLiters: number;
      remainingLiters: number;
      totalAmount: string;
      paidAmount: string;
      pricePerLiter: string;
      deliveryAddress: string;
      deliveryLat: number | null;
      deliveryLng: number | null;
      custLat: number | null;
      custLng: number | null;
      customerNotes: string | null;
      orderStatus: string;
      customerName: string;
      customerPhone: string;
      areaName: string;
    }> = [];

    let tripGpsRows: Array<{
      tripId: number;
      latitude: number;
      longitude: number;
      eventType: string;
      accuracyMeters: number | null;
      deviceRecordedAt: Date;
    }> = [];

    const factoryFundamentals = await getFactoryFundamentals();

    if (tripIds.length > 0) {
      [toRows, tripGpsRows] = await Promise.all([
        db
          .select({
            tripOrder: tripOrders,
            orderNumber: orders.orderNumber,
            requestedLiters: orders.requestedLiters,
            deliveredLiters: orders.deliveredLiters,
            remainingLiters: orders.remainingLiters,
            totalAmount: orders.totalAmount,
            paidAmount: orders.paidAmount,
            pricePerLiter: orders.pricePerLiter,
            deliveryAddress: orders.deliveryAddress,
            deliveryLat: orders.deliveryLat,
            deliveryLng: orders.deliveryLng,
            custLat: customers.latitude,
            custLng: customers.longitude,
            customerNotes: orders.customerNotes,
            orderStatus: orders.status,
            customerName: customers.fullName,
            customerPhone: customers.phone,
            areaName: areas.name,
          })
          .from(tripOrders)
          .innerJoin(orders, eq(tripOrders.orderId, orders.id))
          .innerJoin(customers, eq(orders.customerId, customers.id))
          .innerJoin(areas, eq(orders.areaId, areas.id))
          .where(inArray(tripOrders.tripId, tripIds))
          .orderBy(asc(tripOrders.sequenceOrder)),
        db
          .select({
            tripId: gpsLogs.tripId,
            latitude: gpsLogs.latitude,
            longitude: gpsLogs.longitude,
            eventType: gpsLogs.eventType,
            accuracyMeters: gpsLogs.accuracyMeters,
            sequenceNumber: gpsLogs.sequenceNumber,
            deviceRecordedAt: gpsLogs.deviceRecordedAt,
          })
          .from(gpsLogs)
          .where(inArray(gpsLogs.tripId, tripIds))
          .orderBy(sql`${gpsLogs.sequenceNumber} ASC NULLS LAST`, asc(gpsLogs.deviceRecordedAt)),
      ]);
    }

    const ordersByTrip = new Map<number, typeof toRows>();
    for (const r of toRows) {
      const list = ordersByTrip.get(r.tripOrder.tripId) || [];
      list.push(r);
      ordersByTrip.set(r.tripOrder.tripId, list);
    }

    const gpsByTrip = new Map<number, typeof tripGpsRows>();
    for (const g of tripGpsRows) {
      const list = gpsByTrip.get(g.tripId) || [];
      list.push(g);
      gpsByTrip.set(g.tripId, list);
    }

    res.json(
      tripRows.map((row) => {
        const metrics = computeRouteMetrics(
          gpsByTrip.get(row.trip.id) || [],
          factoryFundamentals.dieselLitersPer100Km
        );
        return {
          ...row.trip,
          tankerName: row.tankerName,
          tankerCapacity: row.tankerCapacity,
          tankerPlate: row.tankerPlate,
          driverName: row.driverName,
          driverPhone: row.driverPhone,
          remainingLoadLiters: Math.max(
            0,
            row.trip.assignedTotalLiters - row.trip.deliveredTotalLiters
          ),
          distanceKm: metrics.distanceKm,
          dieselLiters: metrics.dieselLiters,
          dieselRatePer100Km: metrics.dieselRatePer100Km,
          orders: (ordersByTrip.get(row.trip.id) || []).map((o) => ({
            tripOrderId: o.tripOrder.id,
            orderId: o.tripOrder.orderId,
            allocatedLiters: o.tripOrder.allocatedLiters,
            sequenceOrder: o.tripOrder.sequenceOrder,
            tripOrderStatus: o.tripOrder.status,
            orderNumber: o.orderNumber,
            requestedLiters: o.requestedLiters,
            deliveredLiters: o.deliveredLiters,
            remainingLiters: o.remainingLiters,
            totalAmount: Number(o.totalAmount),
            paidAmount: Number(o.paidAmount),
            remainingDue: Math.max(0, Number(o.totalAmount) - Number(o.paidAmount)),
            pricePerLiter: Number(o.pricePerLiter),
            deliveryAddress: o.deliveryAddress,
            deliveryLat: o.deliveryLat ?? o.custLat,
            deliveryLng: o.deliveryLng ?? o.custLng,
            customerNotes: o.customerNotes,
            orderStatus: o.orderStatus,
            customerName: o.customerName,
            customerPhone: o.customerPhone,
            areaName: o.areaName,
          })),
        };
      })
    );
  } catch (error) {
    handleErr(res, error, 'تعذر تحميل الرحلات');
  }
});

// Create Trip inside Transaction with HARD Tanker Capacity Check (Rule #1)
apiRouter.post('/admin/trips', requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const { tankerId, driverId, items, notes } = req.body;
    if (!tankerId || !driverId || !Array.isArray(items) || items.length === 0) {
      return res
        .status(400)
        .json({ error: 'يرجى تحديد الوايت والسائق وطلب واحد على الأقل للرحلة' });
    }

    const createdTrip = await db.transaction(async (tx) => {
      const [tanker] = await tx
        .select()
        .from(tankers)
        .where(eq(tankers.id, Number(tankerId)))
        .limit(1);
      if (!tanker || !tanker.isActive) {
        throw new Error('الوايت المحدد غير صالح أو غير نشط');
      }

      const [driver] = await tx
        .select()
        .from(drivers)
        .where(eq(drivers.id, Number(driverId)))
        .limit(1);
      if (!driver || !driver.isActive) {
        throw new Error('السائق المحدد غير صالح أو غير نشط');
      }

      let totalAllocated = 0;
      const validatedItems: Array<{ orderId: number; allocatedLiters: number }> = [];

      for (const item of items) {
        const orderId = Number(item.orderId);
        const allocatedLiters = Math.round(Number(item.allocatedLiters));
        if (!Number.isInteger(orderId) || !Number.isFinite(allocatedLiters) || allocatedLiters <= 0) {
          throw new Error('الكمية المخصصة لأحد الطلبات غير صالحة');
        }
        const [ord] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, orderId))
          .limit(1);
        if (!ord) {
          throw new Error('أحد الطلبات المحددة غير موجود');
        }
        if (['cancelled', 'rejected', 'delivered'].includes(ord.status)) {
          throw new Error(`لا يمكن إضافة الطلب #${ord.orderNumber} لحالته الحالية`);
        }
        if (allocatedLiters > ord.remainingLiters) {
          throw new Error(
            `الكمية المخصصة للطلب #${ord.orderNumber} (${allocatedLiters} لتر) تتجاوز الكمية المتبقية (${ord.remainingLiters} لتر)`
          );
        }
        totalAllocated += allocatedLiters;
        validatedItems.push({ orderId, allocatedLiters });
      }

      // BUSINESS RULE #1: Total allocated load MUST NOT exceed tanker capacity
      if (totalAllocated > tanker.capacityLiters) {
        throw new Error(
          `إجمالي الحمولة (${totalAllocated.toLocaleString('en-US')} لتر) يتجاوز السعة القصوى للوايت (${tanker.capacityLiters.toLocaleString('en-US')} لتر)`
        );
      }

      const [trip] = await tx
        .insert(trips)
        .values({
          tripNumber: generateNumber('TR'),
          tankerId: tanker.id,
          driverId: driver.id,
          assignedTotalLiters: totalAllocated,
          deliveredTotalLiters: 0,
          status: 'draft',
          notes: notes ? String(notes).trim() : null,
          createdBy: req.profile!.id,
        })
        .returning();

      for (let i = 0; i < validatedItems.length; i++) {
        await tx.insert(tripOrders).values({
          tripId: trip.id,
          orderId: validatedItems[i].orderId,
          allocatedLiters: validatedItems[i].allocatedLiters,
          sequenceOrder: i + 1,
          status: 'pending',
        });

        await tx
          .update(orders)
          .set({ status: 'assigned', updatedAt: new Date() })
          .where(eq(orders.id, validatedItems[i].orderId));
      }

      await tx.insert(auditLogs).values({
        actorProfileId: req.profile!.id,
        action: 'trip_created',
        entityType: 'trip',
        entityId: trip.id,
        newValue: {
          tripNumber: trip.tripNumber,
          tankerId: tanker.id,
          driverId: driver.id,
          assignedTotalLiters: totalAllocated,
          capacityLiters: tanker.capacityLiters,
        },
      });

      return trip;
    });

    res.status(201).json(createdTrip);
  } catch (error) {
    handleErr(res, error, 'تعذر إنشاء الرحلة');
  }
});

// Approve Trip (Re-verifies Tanker Capacity & notifies Driver - Rule #1 & #2)
apiRouter.post(
  '/admin/trips/:id/approve',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const tripId = Number(req.params.id);
      const updated = await db.transaction(async (tx) => {
        const [trip] = await tx.select().from(trips).where(eq(trips.id, tripId)).limit(1);
        if (!trip) throw new Error('الرحلة غير موجودة');
        if (trip.status !== 'draft') {
          throw new Error('لا يمكن اعتماد هذه الرحلة إلا وهي في حالة مسودة');
        }

        const [tanker] = await tx
          .select()
          .from(tankers)
          .where(eq(tankers.id, trip.tankerId))
          .limit(1);
        const toList = await tx
          .select()
          .from(tripOrders)
          .where(eq(tripOrders.tripId, tripId));
        const totalSum = toList.reduce((acc, item) => acc + item.allocatedLiters, 0);

        if (!tanker || totalSum > tanker.capacityLiters) {
          throw new Error(
            `إجمالي الحمولة (${totalSum} لتر) يتجاوز السعة القصوى للوايت (${tanker?.capacityLiters ?? 0} لتر)`
          );
        }

        const [approvedTrip] = await tx
          .update(trips)
          .set({
            status: 'approved',
            assignedTotalLiters: totalSum,
            approvedBy: req.profile!.id,
            approvedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(trips.id, tripId))
          .returning();

        const [drv] = await tx
          .select()
          .from(drivers)
          .where(eq(drivers.id, trip.driverId))
          .limit(1);
        if (drv?.profileId) {
          await tx.insert(notifications).values({
            recipientProfileId: drv.profileId,
            title: `تم اعتماد الرحلة #${trip.tripNumber}`,
            body: `يمكنك الآن بدء الرحلة بحمولة ${totalSum.toLocaleString('en-US')} لتر على ${tanker.name}`,
            type: 'trip_approved',
            referenceType: 'trip',
            referenceId: tripId,
          });
        }

        await tx.insert(auditLogs).values({
          actorProfileId: req.profile!.id,
          action: 'trip_approved',
          entityType: 'trip',
          entityId: tripId,
          oldValue: { status: 'draft' },
          newValue: { status: 'approved', assignedTotalLiters: totalSum },
        });

        return approvedTrip;
      });

      res.json(updated);
    } catch (error) {
      handleErr(res, error, 'تعذر اعتماد الرحلة');
    }
  }
);

// ==================== DRIVER WORKFLOW & OFFLINE-FIRST SYNC ====================

apiRouter.post(
  '/driver/trips/:id/start',
  requireRole('driver', 'admin'),
  async (req: AuthRequest, res) => {
    try {
      const tripId = Number(req.params.id);
      const { latitude, longitude, deviceRecordedAt, clientEventId } = req.body;

      const updated = await db.transaction(async (tx) => {
        const [trip] = await tx.select().from(trips).where(eq(trips.id, tripId)).limit(1);
        if (!trip) throw new Error('الرحلة غير موجودة');

        if (req.profile!.role === 'driver') {
          const [drv] = await tx
            .select()
            .from(drivers)
            .where(eq(drivers.profileId, req.profile!.id))
            .limit(1);
          if (!drv || drv.id !== trip.driverId) {
            throw new Error('لا يمكن بدء رحلة غير مخصصة لك');
          }
        }

        // BUSINESS RULE #2: Driver CANNOT start trip without Manager Approval
        if (trip.status !== 'approved') {
          throw new Error('لا يمكن بدء الرحلة قبل اعتماد المدير عليها');
        }

        const startTime = deviceRecordedAt ? new Date(deviceRecordedAt) : new Date();
        const lat = latitude !== undefined && latitude !== null ? Number(latitude) : FACTORY_INFO.latitude;
        const lng = longitude !== undefined && longitude !== null ? Number(longitude) : FACTORY_INFO.longitude;

        const [started] = await tx
          .update(trips)
          .set({
            status: 'in_progress',
            startedAt: startTime,
            startLat: lat,
            startLng: lng,
            updatedAt: new Date(),
          })
          .where(eq(trips.id, tripId))
          .returning();

        await tx
          .update(tankers)
          .set({ status: 'on_trip', updatedAt: new Date() })
          .where(eq(tankers.id, trip.tankerId));

        const linkedOrders = await tx
          .select()
          .from(tripOrders)
          .where(eq(tripOrders.tripId, tripId));

        if (linkedOrders.length > 0) {
          const oIds = linkedOrders.map((o) => o.orderId);
          await tx
            .update(orders)
            .set({ status: 'in_transit', updatedAt: new Date() })
            .where(inArray(orders.id, oIds));
        }

        const startSeq =
          req.body.sequenceNumber !== undefined &&
          req.body.sequenceNumber !== null &&
          Number.isInteger(Number(req.body.sequenceNumber))
            ? Number(req.body.sequenceNumber)
            : null;

        await tx
          .insert(gpsLogs)
          .values({
            clientEventId: clientEventId || `start-${tripId}-${startTime.getTime()}`,
            tripId,
            driverId: trip.driverId,
            latitude: lat,
            longitude: lng,
            speedKmh: 0,
            accuracyMeters: req.body.accuracyMeters ? Number(req.body.accuracyMeters) : null,
            eventType: 'trip_start',
            sequenceNumber: startSeq,
            deviceRecordedAt: startTime,
            serverReceivedAt: new Date(),
          })
          .onConflictDoNothing({ target: gpsLogs.clientEventId });

        return started;
      });

      res.json(updated);
    } catch (error) {
      handleErr(res, error, 'تعذر بدء الرحلة');
    }
  }
);

apiRouter.post(
  '/driver/trips/:id/complete',
  requireRole('driver', 'admin'),
  async (req: AuthRequest, res) => {
    try {
      const tripId = Number(req.params.id);
      const { latitude, longitude, deviceRecordedAt, clientEventId } = req.body;

      const updated = await db.transaction(async (tx) => {
        const [trip] = await tx.select().from(trips).where(eq(trips.id, tripId)).limit(1);
        if (!trip) throw new Error('الرحلة غير موجودة');

        if (req.profile!.role === 'driver') {
          const [drv] = await tx
            .select()
            .from(drivers)
            .where(eq(drivers.profileId, req.profile!.id))
            .limit(1);
          if (!drv || drv.id !== trip.driverId) {
            throw new Error('لا يمكن إنهاء رحلة غير مخصصة لك');
          }
        }

        if (trip.status !== 'in_progress') {
          throw new Error('الرحلة ليست قيد التنفيذ حالياً');
        }

        const endTime = deviceRecordedAt ? new Date(deviceRecordedAt) : new Date();
        const lat = latitude !== undefined && latitude !== null ? Number(latitude) : null;
        const lng = longitude !== undefined && longitude !== null ? Number(longitude) : null;

        const [completed] = await tx
          .update(trips)
          .set({
            status: 'completed',
            endedAt: endTime,
            endLat: lat,
            endLng: lng,
            updatedAt: new Date(),
          })
          .where(eq(trips.id, tripId))
          .returning();

        await tx
          .update(tankers)
          .set({ status: 'available', updatedAt: new Date() })
          .where(eq(tankers.id, trip.tankerId));

        if (lat !== null && lng !== null) {
          const endSeq =
            req.body.sequenceNumber !== undefined &&
            req.body.sequenceNumber !== null &&
            Number.isInteger(Number(req.body.sequenceNumber))
              ? Number(req.body.sequenceNumber)
              : null;

          await tx
            .insert(gpsLogs)
            .values({
              clientEventId: clientEventId || `end-${tripId}-${endTime.getTime()}`,
              tripId,
              driverId: trip.driverId,
              latitude: lat,
              longitude: lng,
              speedKmh: 0,
              accuracyMeters: req.body.accuracyMeters ? Number(req.body.accuracyMeters) : null,
              eventType: 'trip_end',
              sequenceNumber: endSeq,
              deviceRecordedAt: endTime,
              serverReceivedAt: new Date(),
            })
            .onConflictDoNothing({ target: gpsLogs.clientEventId });
        }

        return completed;
      });

      res.json(updated);
    } catch (error) {
      handleErr(res, error, 'تعذر إنهاء الرحلة');
    }
  }
);

// ==================== DRIVER CUSTOMER DIRECTORY & ADD CUSTOMER ====================

apiRouter.get(
  '/driver/customers',
  requireRole('driver', 'admin'),
  async (_req: AuthRequest, res) => {
    try {
      const rows = await db
        .select({
          id: customers.id,
          fullName: customers.fullName,
          phone: customers.phone,
          areaId: customers.areaId,
          areaName: areas.name,
          detailedAddress: customers.detailedAddress,
          latitude: customers.latitude,
          longitude: customers.longitude,
          tankCapacityLiters: customers.tankCapacityLiters,
        })
        .from(customers)
        .leftJoin(areas, eq(customers.areaId, areas.id))
        .where(eq(customers.isActive, true))
        .orderBy(desc(customers.createdAt));

      res.json(rows);
    } catch (error) {
      handleErr(res, error, 'تعذر تحميل قائمة العملاء');
    }
  }
);

apiRouter.post(
  '/driver/customers',
  requireRole('driver', 'admin'),
  async (req: AuthRequest, res) => {
    try {
      const {
        fullName,
        phone,
        areaId,
        areaName,
        detailedAddress,
        latitude,
        longitude,
        tankCapacityLiters,
        notes,
      } = req.body;

      const cleanName = String(fullName ?? '').trim();
      const cleanPhone = String(phone ?? '').trim();
      if (!cleanName || !cleanPhone) {
        return res.status(400).json({ error: 'اسم العميل ورقم الهاتف مطلوبان' });
      }

      const cap = tankCapacityLiters ? Math.round(Number(tankCapacityLiters)) : 3000;
      if (!Number.isFinite(cap) || cap < 500 || cap > 50000) {
        return res.status(400).json({ error: 'سعة الخزان يجب أن تكون بين 500 و 50,000 لتر' });
      }

      let resolvedAreaId: number | null = areaId ? Number(areaId) : null;
      let resolvedAreaName: string | null = null;
      if (resolvedAreaId || normalizeAreaName(areaName)) {
        const resolved = await resolveOrCreateArea({
          areaId: resolvedAreaId,
          areaName,
          actorProfileId: req.profile!.id,
          actorRole: req.profile!.role,
        });
        resolvedAreaId = resolved.id;
        resolvedAreaName = resolved.name;
      }

      const [created] = await db
        .insert(customers)
        .values({
          fullName: cleanName,
          phone: cleanPhone,
          areaId: resolvedAreaId,
          detailedAddress: detailedAddress ? String(detailedAddress).trim() : null,
          latitude: latitude !== undefined && latitude !== null ? Number(latitude) : null,
          longitude: longitude !== undefined && longitude !== null ? Number(longitude) : null,
          tankCapacityLiters: cap,
          notes: notes ? String(notes).trim() : null,
        })
        .returning();

      await createAudit(
        req.profile!.id,
        'driver_create_customer',
        'customer',
        created.id,
        null,
        { fullName: cleanName, phone: cleanPhone, areaId: resolvedAreaId }
      );

      await notifyAdmins(
        `عميل جديد مضاف بواسطة السائق`,
        `أضاف السائق ${req.profile!.fullName} العميل «${cleanName}» (${cleanPhone})`,
        'customer_added',
        'customer',
        created.id
      );

      res.status(201).json({
        ...created,
        areaName: resolvedAreaName,
      });
    } catch (error) {
      handleErr(res, error, 'تعذر إضافة العميل');
    }
  }
);

// Per-trip in-process async mutex so concurrent /driver/sync calls for the same trip serialize safely
const driverTripSyncMutex = new Map<number, Promise<void>>();

async function withDriverTripLocks<T>(tripIds: number[], task: () => Promise<T>): Promise<T> {
  const uniqueSortedIds = Array.from(
    new Set(tripIds.filter((id) => Number.isInteger(id) && id > 0))
  ).sort((a, b) => a - b);

  if (uniqueSortedIds.length === 0) {
    return task();
  }

  const releases: Array<() => void> = [];
  for (const tripId of uniqueSortedIds) {
    const prev = driverTripSyncMutex.get(tripId) || Promise.resolve();
    let releaseCurrent!: () => void;
    const current = new Promise<void>((resolve) => {
      releaseCurrent = resolve;
    });
    const chained = prev.then(() => current);
    driverTripSyncMutex.set(tripId, chained);
    await prev;
    releases.push(() => {
      releaseCurrent();
      if (driverTripSyncMutex.get(tripId) === chained) {
        driverTripSyncMutex.delete(tripId);
      }
    });
  }

  try {
    return await task();
  } finally {
    for (const release of releases) {
      release();
    }
  }
}

function parseOptionalSequenceNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num)) return null;
  return num;
}

function compareIncomingGpsFifo(a: Record<string, unknown>, b: Record<string, unknown>): number {
  const seqA = parseOptionalSequenceNumber(a.sequenceNumber);
  const seqB = parseOptionalSequenceNumber(b.sequenceNumber);
  const safeSeqA = seqA !== null ? seqA : Number.MAX_SAFE_INTEGER;
  const safeSeqB = seqB !== null ? seqB : Number.MAX_SAFE_INTEGER;
  if (safeSeqA !== safeSeqB) return safeSeqA - safeSeqB;

  const tA = a.deviceRecordedAt ? new Date(String(a.deviceRecordedAt)).getTime() : 0;
  const tB = b.deviceRecordedAt ? new Date(String(b.deviceRecordedAt)).getTime() : 0;
  const safeTA = Number.isFinite(tA) ? tA : 0;
  const safeTB = Number.isFinite(tB) ? tB : 0;
  if (safeTA !== safeTB) return safeTA - safeTB;

  return String(a.clientEventId || '').localeCompare(String(b.clientEventId || ''));
}

// OFFLINE-FIRST IDEMPOTENT FIFO SYNC (GPS Logs + Deliveries + Offline Customers & Orders)
// Accepts Authorization: Bearer <driver-token> (for Android background service) as well as session cookie.
// Preserves original deviceRecordedAt (including old offline timestamps) and orders strictly by sequenceNumber ASC, deviceRecordedAt ASC!
apiRouter.post(
  '/driver/sync',
  requireRole('driver', 'admin'),
  async (req: AuthRequest, res) => {
    try {
      const rawGpsItems: Array<Record<string, unknown>> = Array.isArray(req.body.gpsLogs)
        ? req.body.gpsLogs
        : [];
      const deliveryItems = Array.isArray(req.body.deliveries) ? req.body.deliveries : [];
      const customerItems = Array.isArray(req.body.customers) ? req.body.customers : [];
      const orderItems = Array.isArray(req.body.orders) ? req.body.orders : [];

      // Always sort incoming GPS points strictly by sequenceNumber ASC, then deviceRecordedAt ASC
      const gpsItems = [...rawGpsItems].sort(compareIncomingGpsFifo);

      let driverIdScope: number | null = null;
      if (req.profile!.role === 'driver') {
        const [drv] = await db
          .select()
          .from(drivers)
          .where(eq(drivers.profileId, req.profile!.id))
          .limit(1);
        if (!drv) {
          return res.status(403).json({ error: 'حسابك غير مرتبط بسائق مسجل' });
        }
        driverIdScope = drv.id;
      }

      const lockTripIds: number[] = [
        ...gpsItems.map((g) => Number(g.tripId)),
        ...deliveryItems.map((d: Record<string, unknown>) => Number(d.tripId)),
      ].filter((id) => Number.isInteger(id) && id > 0);

      const syncPayload = await withDriverTripLocks(lockTripIds, async () => {
      const syncedGpsIds: string[] = [];
      const syncedDeliveryIds: string[] = [];
      const syncedCustomerIds: string[] = [];
      const syncedOrderIds: string[] = [];
      const errors: Array<{ clientEventId: string; reason?: string; error: string }> = [];
      const gpsRejected: Array<{ clientEventId: string; reason: string; error: string }> = [];
      const offlineCustomerIdMap = new Map<string, number>();

      // 0a. Sync Offline-Created Customers first so offline orders can link to them
      for (const c of customerItems) {
        const clientEventId = String(c.clientEventId || '');
        if (!clientEventId) continue;
        try {
          const cleanName = String(c.fullName ?? '').trim();
          const cleanPhone = String(c.phone ?? '').trim();
          if (!cleanName || !cleanPhone) {
            throw new Error('اسم العميل ورقم الهاتف مطلوبان');
          }

          // Deduplicate on phone + name if already synced earlier
          const existing = await db
            .select()
            .from(customers)
            .where(and(eq(customers.phone, cleanPhone), eq(customers.fullName, cleanName)))
            .limit(1);

          if (existing.length > 0) {
            offlineCustomerIdMap.set(clientEventId, existing[0].id);
            syncedCustomerIds.push(clientEventId);
            continue;
          }

          let resolvedAreaId: number | null = c.areaId ? Number(c.areaId) : null;
          if (resolvedAreaId || normalizeAreaName(c.areaName)) {
            const resolved = await resolveOrCreateArea({
              areaId: resolvedAreaId,
              areaName: c.areaName,
              actorProfileId: req.profile!.id,
              actorRole: req.profile!.role,
            });
            resolvedAreaId = resolved.id;
          }

          const cap = c.tankCapacityLiters ? Math.round(Number(c.tankCapacityLiters)) : 3000;
          const safeCap = Number.isFinite(cap) && cap >= 500 && cap <= 50000 ? cap : 3000;

          const [created] = await db
            .insert(customers)
            .values({
              fullName: cleanName,
              phone: cleanPhone,
              areaId: resolvedAreaId,
              detailedAddress: c.detailedAddress ? String(c.detailedAddress).trim() : null,
              latitude: c.latitude !== undefined && c.latitude !== null ? Number(c.latitude) : null,
              longitude:
                c.longitude !== undefined && c.longitude !== null ? Number(c.longitude) : null,
              tankCapacityLiters: safeCap,
              notes: c.notes ? String(c.notes).trim() : null,
            })
            .returning();

          offlineCustomerIdMap.set(clientEventId, created.id);
          syncedCustomerIds.push(clientEventId);

          await notifyAdmins(
            `عميل جديد مضاف بواسطة السائق (مزامنة)`,
            `أضاف السائق ${req.profile!.fullName} العميل «${cleanName}» (${cleanPhone})`,
            'customer_added',
            'customer',
            created.id
          );
        } catch (err) {
          errors.push({
            clientEventId,
            error: err instanceof Error ? err.message : 'فشل مزامنة العميل',
          });
        }
      }

      // 0b. Sync Offline-Created Orders (server-side authoritative pricing)
      for (const o of orderItems) {
        const clientEventId = String(o.clientEventId || '');
        if (!clientEventId) continue;
        try {
          const dup = await db
            .select()
            .from(orders)
            .where(eq(orders.clientRequestId, clientEventId))
            .limit(1);
          if (dup.length > 0) {
            syncedOrderIds.push(clientEventId);
            continue;
          }

          const mappedCustId = o.customerClientEventId
            ? offlineCustomerIdMap.get(String(o.customerClientEventId))
            : undefined;
          const targetCustId = mappedCustId || (o.customerId ? Number(o.customerId) : null);
          if (!targetCustId) {
            throw new Error('العميل المرتبط بالطلب غير موجود');
          }

          const [cust] = await db
            .select()
            .from(customers)
            .where(eq(customers.id, targetCustId))
            .limit(1);
          if (!cust) throw new Error('العميل المرتبط بالطلب غير موجود');

          const liters = Math.round(Number(o.requestedLiters));
          if (!Number.isFinite(liters) || liters < 100 || liters > 100000) {
            throw new Error('الكمية المطلوبة غير صالحة');
          }

          let resolvedAreaId: number | null = o.areaId ? Number(o.areaId) : null;
          if (!resolvedAreaId && normalizeAreaName(o.areaName)) {
            const resolved = await resolveOrCreateArea({
              areaName: o.areaName,
              actorProfileId: req.profile!.id,
              actorRole: req.profile!.role,
            });
            resolvedAreaId = resolved.id;
          } else if (!resolvedAreaId) {
            resolvedAreaId = cust.areaId;
          }

          if (!resolvedAreaId) {
            throw new Error('يرجى تحديد المنطقة للطلب');
          }

          const pricing = await resolveEffectivePrice(cust.id, resolvedAreaId);
          const totalAmount = Number((liters * pricing.pricePerLiter).toFixed(2));
          const finalAddress =
            (o.deliveryAddress && String(o.deliveryAddress).trim()) ||
            cust.detailedAddress ||
            'عنوان التوصيل المسجل';

          const [createdOrd] = await db
            .insert(orders)
            .values({
              orderNumber: generateNumber('MS'),
              clientRequestId: clientEventId,
              customerId: cust.id,
              areaId: resolvedAreaId,
              requestedLiters: liters,
              deliveredLiters: 0,
              remainingLiters: liters,
              pricePerLiter: pricing.pricePerLiter.toFixed(2),
              priceSource: pricing.priceSource,
              totalAmount: totalAmount.toFixed(2),
              paidAmount: '0',
              deliveryAddress: finalAddress,
              deliveryLat:
                o.deliveryLat !== undefined && o.deliveryLat !== null
                  ? Number(o.deliveryLat)
                  : cust.latitude,
              deliveryLng:
                o.deliveryLng !== undefined && o.deliveryLng !== null
                  ? Number(o.deliveryLng)
                  : cust.longitude,
              customerNotes: o.customerNotes ? String(o.customerNotes).trim() : null,
              status: 'new',
              paymentMethod: 'cash_on_delivery',
              createdBy: req.profile!.id,
            })
            .returning();

          syncedOrderIds.push(clientEventId);

          await notifyAdmins(
            `طلب مياه جديد #${createdOrd.orderNumber}`,
            `العميل ${cust.fullName} طلب ${liters.toLocaleString('en-US')} لتر (بواسطة السائق ${req.profile!.fullName} - مزامنة)`,
            'order_status',
            'order',
            createdOrd.id
          );
        } catch (err) {
          errors.push({
            clientEventId,
            error: err instanceof Error ? err.message : 'فشل مزامنة الطلب',
          });
        }
      }

      // 1. Sync GPS Logs in strict FIFO order (Immutable Source of Truth, idempotent via clientEventId)
      // Accepts arbitrarily old deviceRecordedAt timestamps recorded during offline periods.
      for (const g of gpsItems) {
        const clientEventId = g.clientEventId ? String(g.clientEventId).trim() : '';
        if (!clientEventId) {
          const rej = {
            clientEventId: '',
            reason: 'missing_client_event_id',
            error: 'معرّف النقطة clientEventId مفقود',
          };
          gpsRejected.push(rej);
          errors.push(rej);
          continue;
        }

        const tripIdNum = Number(g.tripId);
        const latNum = Number(g.latitude);
        const lngNum = Number(g.longitude);
        if (
          !Number.isInteger(tripIdNum) ||
          tripIdNum <= 0 ||
          !Number.isFinite(latNum) ||
          !Number.isFinite(lngNum) ||
          latNum < -90 ||
          latNum > 90 ||
          lngNum < -180 ||
          lngNum > 180
        ) {
          const rej = {
            clientEventId,
            reason: 'invalid_coordinates_or_trip_id',
            error: 'بيانات الرحلة أو الإحداثيات (latitude/longitude) غير صالحة',
          };
          gpsRejected.push(rej);
          errors.push(rej);
          continue;
        }

        const parsedDeviceRecordedAt = g.deviceRecordedAt
          ? new Date(String(g.deviceRecordedAt))
          : null;
        if (!parsedDeviceRecordedAt || Number.isNaN(parsedDeviceRecordedAt.getTime())) {
          const rej = {
            clientEventId,
            reason: 'invalid_device_recorded_at',
            error: 'طابع الوقت deviceRecordedAt غير صالح',
          };
          gpsRejected.push(rej);
          errors.push(rej);
          continue;
        }

        const seqNum = parseOptionalSequenceNumber(g.sequenceNumber);

        try {
          const [trip] = await db
            .select()
            .from(trips)
            .where(eq(trips.id, tripIdNum))
            .limit(1);
          if (!trip) {
            const rej = {
              clientEventId,
              reason: 'trip_not_found',
              error: `الرحلة #${tripIdNum} غير موجودة`,
            };
            gpsRejected.push(rej);
            errors.push(rej);
            continue;
          }
          if (driverIdScope && trip.driverId !== driverIdScope) {
            const rej = {
              clientEventId,
              reason: 'unauthorized_driver_for_trip',
              error: `غير مصرح لهذا السائق بالمزامنة على الرحلة #${tripIdNum}`,
            };
            gpsRejected.push(rej);
            errors.push(rej);
            continue;
          }

          // If driver started an approved trip while offline, transition trip to in_progress cleanly
          if (g.eventType === 'trip_start' && trip.status === 'approved') {
            await db.transaction(async (tx) => {
              await tx
                .update(trips)
                .set({
                  status: 'in_progress',
                  startedAt: parsedDeviceRecordedAt,
                  startLat: latNum,
                  startLng: lngNum,
                  updatedAt: new Date(),
                })
                .where(eq(trips.id, trip.id));

              await tx
                .update(tankers)
                .set({ status: 'on_trip', updatedAt: new Date() })
                .where(eq(tankers.id, trip.tankerId));

              const linkedOrders = await tx
                .select()
                .from(tripOrders)
                .where(eq(tripOrders.tripId, trip.id));
              if (linkedOrders.length > 0) {
                await tx
                  .update(orders)
                  .set({ status: 'in_transit', updatedAt: new Date() })
                  .where(
                    inArray(
                      orders.id,
                      linkedOrders.map((lo) => lo.orderId)
                    )
                  );
              }
            });
          }

          // Idempotent insert: duplicate clientEventId is ignored without error and confirmed in syncedGpsIds
          await db
            .insert(gpsLogs)
            .values({
              clientEventId,
              tripId: trip.id,
              driverId: trip.driverId,
              latitude: latNum,
              longitude: lngNum,
              speedKmh:
                g.speedKmh !== undefined && g.speedKmh !== null && Number.isFinite(Number(g.speedKmh))
                  ? Number(g.speedKmh)
                  : null,
              accuracyMeters:
                g.accuracyMeters !== undefined &&
                g.accuracyMeters !== null &&
                Number.isFinite(Number(g.accuracyMeters))
                  ? Number(g.accuracyMeters)
                  : null,
              eventType: g.eventType ? String(g.eventType) : 'track',
              stopDurationSeconds:
                g.stopDurationSeconds !== undefined &&
                g.stopDurationSeconds !== null &&
                Number.isFinite(Number(g.stopDurationSeconds))
                  ? Math.round(Number(g.stopDurationSeconds))
                  : null,
              sequenceNumber: seqNum,
              // Device original timestamp preserved verbatim (never rejected for being old!)
              deviceRecordedAt: parsedDeviceRecordedAt,
              serverReceivedAt: new Date(),
            })
            .onConflictDoNothing({ target: gpsLogs.clientEventId });

          // If driver ended an in_progress trip while offline, complete it cleanly on sync
          if (g.eventType === 'trip_end' && trip.status === 'in_progress') {
            await db.transaction(async (tx) => {
              await tx
                .update(trips)
                .set({
                  status: 'completed',
                  endedAt: parsedDeviceRecordedAt,
                  endLat: latNum,
                  endLng: lngNum,
                  updatedAt: new Date(),
                })
                .where(eq(trips.id, trip.id));

              await tx
                .update(tankers)
                .set({ status: 'available', updatedAt: new Date() })
                .where(eq(tankers.id, trip.tankerId));
            });
          }

          syncedGpsIds.push(clientEventId);
        } catch (err) {
          const rej = {
            clientEventId,
            reason: 'db_insert_failed',
            error: err instanceof Error ? err.message : 'GPS sync failed',
          };
          gpsRejected.push(rej);
          errors.push(rej);
        }
      }

      // 2. Sync Deliveries & Cash Collections inside per-delivery transactions
      for (const d of deliveryItems) {
        const clientEventId = String(d.clientEventId || `del-${Date.now()}-${Math.random()}`);
        try {
          await db.transaction(async (tx) => {
            const dup = await tx
              .select()
              .from(deliveries)
              .where(eq(deliveries.clientEventId, clientEventId))
              .limit(1);
            if (dup.length > 0) {
              return; // Already synced, idempotent success
            }

            const [trip] = await tx
              .select()
              .from(trips)
              .where(eq(trips.id, Number(d.tripId)))
              .limit(1);
            if (!trip) throw new Error('الرحلة غير موجودة');
            if (driverIdScope && trip.driverId !== driverIdScope) {
              throw new Error('غير مصرح بتسجيل تسليم لهذه الرحلة');
            }

            const [ord] = await tx
              .select()
              .from(orders)
              .where(eq(orders.id, Number(d.orderId)))
              .limit(1);
            if (!ord) throw new Error('الطلب غير موجود');

            const deliveredLiters = Math.round(Number(d.deliveredLiters));
            const cashCollected = Number(d.cashCollected || 0);
            if (!Number.isFinite(deliveredLiters) || deliveredLiters < 0) {
              throw new Error('الكمية المسلمة غير صالحة');
            }
            if (deliveredLiters > ord.remainingLiters) {
              throw new Error(
                `الكمية المسلمة (${deliveredLiters}) تتجاوز المتبقي في الطلب (${ord.remainingLiters})`
              );
            }

            const currentDue = Math.max(0, Number(ord.totalAmount) - Number(ord.paidAmount));
            if (cashCollected < 0) {
              throw new Error('المبلغ المحصل لا يمكن أن يكون سالباً');
            }
            if (cashCollected > currentDue + 0.01) {
              throw new Error(
                `المبلغ المحصل (${cashCollected}) يتجاوز المستحق (${currentDue}). يتطلب صلاحية إدارية.`
              );
            }

            const newDelivered = ord.deliveredLiters + deliveredLiters;
            const newRemaining = Math.max(0, ord.requestedLiters - newDelivered);
            const newPaid = Number((Number(ord.paidAmount) + cashCollected).toFixed(2));
            const newOrderStatus =
              newRemaining === 0
                ? 'delivered'
                : newDelivered > 0
                ? 'partially_delivered'
                : ord.status;

            const deviceTime = d.deviceRecordedAt ? new Date(d.deviceRecordedAt) : new Date();

            const [delRow] = await tx
              .insert(deliveries)
              .values({
                clientEventId,
                tripId: trip.id,
                orderId: ord.id,
                driverId: trip.driverId,
                requestedLiters: ord.requestedLiters,
                deliveredLiters,
                remainingLiters: newRemaining,
                cashCollected: cashCollected.toFixed(2),
                notes: d.notes ? String(d.notes).trim() : null,
                latitude: d.latitude !== undefined && d.latitude !== null ? Number(d.latitude) : null,
                longitude: d.longitude !== undefined && d.longitude !== null ? Number(d.longitude) : null,
                deviceRecordedAt: deviceTime,
                serverReceivedAt: new Date(),
              })
              .returning();

            await tx
              .update(orders)
              .set({
                deliveredLiters: newDelivered,
                remainingLiters: newRemaining,
                paidAmount: newPaid.toFixed(2),
                status: newOrderStatus,
                updatedAt: new Date(),
              })
              .where(eq(orders.id, ord.id));

            await tx
              .update(tripOrders)
              .set({
                status: newRemaining === 0 ? 'completed' : 'partial',
              })
              .where(and(eq(tripOrders.tripId, trip.id), eq(tripOrders.orderId, ord.id)));

            await tx
              .update(trips)
              .set({
                deliveredTotalLiters: trip.deliveredTotalLiters + deliveredLiters,
                updatedAt: new Date(),
              })
              .where(eq(trips.id, trip.id));

            // Update customer's last fill date & reminder
            const [cust] = await tx
              .select()
              .from(customers)
              .where(eq(customers.id, ord.customerId))
              .limit(1);
            if (cust && deliveredLiters > 0) {
              const nextRem = cust.reminderIntervalDays
                ? new Date(
                    deviceTime.getTime() + cust.reminderIntervalDays * 24 * 60 * 60 * 1000
                  )
                : cust.nextReminderDate;
              await tx
                .update(customers)
                .set({
                  lastFillDate: deviceTime,
                  lastDeliveredLiters: deliveredLiters,
                  nextReminderDate: nextRem,
                  updatedAt: new Date(),
                })
                .where(eq(customers.id, cust.id));
            }

            if (cashCollected > 0) {
              const remAfter = Math.max(0, Number(ord.totalAmount) - newPaid);
              await tx.insert(payments).values({
                clientEventId: `pay-${clientEventId}`,
                orderId: ord.id,
                tripId: trip.id,
                driverId: trip.driverId,
                deliveryId: delRow.id,
                amount: cashCollected.toFixed(2),
                orderTotalSnapshot: ord.totalAmount,
                remainingAfterPayment: remAfter.toFixed(2),
                paymentMethod: 'cash_on_delivery',
                collectedAt: deviceTime,
                recordedBy: req.profile!.id,
              });
            }

            if (d.latitude !== undefined && d.longitude !== undefined) {
              await tx
                .insert(gpsLogs)
                .values({
                  clientEventId: `gps-del-${clientEventId}`,
                  tripId: trip.id,
                  driverId: trip.driverId,
                  latitude: Number(d.latitude),
                  longitude: Number(d.longitude),
                  speedKmh: 0,
                  eventType: 'delivery',
                  deviceRecordedAt: deviceTime,
                  serverReceivedAt: new Date(),
                })
                .onConflictDoNothing({ target: gpsLogs.clientEventId });
            }
          });

          syncedDeliveryIds.push(clientEventId);
        } catch (err) {
          errors.push({
            clientEventId,
            error: err instanceof Error ? err.message : 'فشل مزامنة التسليم',
          });
        }
      }

      // 3. Server-side Geofence Failsafe for synced trips (auto-delivery on tank stop + auto-return within 10m of factory)
      const touchedTripIds: number[] = Array.from(
        new Set<number>(
          (gpsItems as Array<{ tripId?: unknown }>)
            .map((g) => Number(g.tripId))
            .filter((id) => Number.isInteger(id) && id > 0)
        )
      );
      const autoClosedTripIds: number[] = [];
      const autoDeliveredOrderIds: number[] = [];

      if (touchedTripIds.length > 0) {
        const factory = await getFactoryFundamentals();
        for (const tId of touchedTripIds) {
          const [tr] = await db.select().from(trips).where(eq(trips.id, tId)).limit(1);
          if (!tr) continue;
          if (driverIdScope && tr.driverId !== driverIdScope) continue;

          const allPts = await db
            .select()
            .from(gpsLogs)
            .where(eq(gpsLogs.tripId, tId))
            .orderBy(sql`${gpsLogs.sequenceNumber} ASC NULLS LAST`, asc(gpsLogs.deviceRecordedAt));
          const actualPts = extractActualTankerPoints(allPts);

          // 3a. Auto-deliver any pending trip order when tanker reaches within 20m circular radius of its targeted home tank
          if (actualPts.length > 0) {
            const pendingOrders = await db
              .select({
                tripOrder: tripOrders,
                order: orders,
                custLat: customers.latitude,
                custLng: customers.longitude,
                custName: customers.fullName,
                custProfileId: customers.profileId,
              })
              .from(tripOrders)
              .innerJoin(orders, eq(tripOrders.orderId, orders.id))
              .innerJoin(customers, eq(orders.customerId, customers.id))
              .where(eq(tripOrders.tripId, tId));

            for (const po of pendingOrders) {
              if (
                po.order.remainingLiters <= 0 ||
                ['delivered', 'cancelled', 'rejected'].includes(po.order.status)
              ) {
                continue;
              }
              const tankLat = po.order.deliveryLat ?? po.custLat;
              const tankLng = po.order.deliveryLng ?? po.custLng;
              if (tankLat === null || tankLng === null) continue;

              const matchedArrival = actualPts.find(
                (pt) =>
                  haversineMeters(pt.latitude, pt.longitude, tankLat, tankLng) <=
                  CUSTOMER_TANK_GEOFENCE_METERS
              );
              if (!matchedArrival) continue;

              const autoEventId = `auto-del-${tId}-${po.order.id}`;
              const dupDel = await db
                .select({ id: deliveries.id })
                .from(deliveries)
                .where(eq(deliveries.clientEventId, autoEventId))
                .limit(1);
              if (dupDel.length > 0) continue;

              const deliverQty = Math.min(po.tripOrder.allocatedLiters, po.order.remainingLiters);
              if (deliverQty <= 0) continue;

              await db.transaction(async (tx) => {
                const newDelivered = po.order.deliveredLiters + deliverQty;
                const newRemaining = Math.max(0, po.order.requestedLiters - newDelivered);
                const newStatus = newRemaining === 0 ? 'delivered' : 'partially_delivered';

                await tx.insert(deliveries).values({
                  clientEventId: autoEventId,
                  tripId: tId,
                  orderId: po.order.id,
                  driverId: tr.driverId,
                  requestedLiters: po.order.requestedLiters,
                  deliveredLiters: deliverQty,
                  remainingLiters: newRemaining,
                  cashCollected: '0.00',
                  notes: `تسليم تلقائي عند وصول الوايت ضمن ${CUSTOMER_TANK_GEOFENCE_METERS} متراً دائرياً من خزان الزبون`,
                  latitude: matchedArrival.latitude,
                  longitude: matchedArrival.longitude,
                  deviceRecordedAt: matchedArrival.deviceRecordedAt,
                  serverReceivedAt: new Date(),
                });

                await tx
                  .update(orders)
                  .set({
                    deliveredLiters: newDelivered,
                    remainingLiters: newRemaining,
                    status: newStatus,
                    updatedAt: new Date(),
                  })
                  .where(eq(orders.id, po.order.id));

                await tx
                  .update(tripOrders)
                  .set({ status: newRemaining === 0 ? 'completed' : 'partial' })
                  .where(eq(tripOrders.id, po.tripOrder.id));

                await tx
                  .update(trips)
                  .set({
                    deliveredTotalLiters: sql`${trips.deliveredTotalLiters} + ${deliverQty}`,
                    updatedAt: new Date(),
                  })
                  .where(eq(trips.id, tId));

                await tx
                  .update(customers)
                  .set({
                    lastFillDate: matchedArrival.deviceRecordedAt,
                    lastDeliveredLiters: deliverQty,
                    updatedAt: new Date(),
                  })
                  .where(eq(customers.id, po.order.customerId));
              });

              autoDeliveredOrderIds.push(po.order.id);
              await notifyAdmins(
                `تسليم تلقائي للطلب #${po.order.orderNumber}`,
                `وصل الوايت ضمن ${CUSTOMER_TANK_GEOFENCE_METERS} متراً دائرياً من خزان العميل ${po.custName} وتم تحويل الطلب تلقائياً إلى تم التسليم (${deliverQty.toLocaleString('en-US')} لتر).`,
                'delivery',
                'order',
                po.order.id
              );
              if (po.custProfileId) {
                await db.insert(notifications).values({
                  recipientProfileId: po.custProfileId,
                  title: `تم تسليم طلبك #${po.order.orderNumber}`,
                  body: `وصل الوايت إلى خزانك وتم تسجيل تسليم ${deliverQty.toLocaleString('en-US')} لتر بنجاح.`,
                  type: 'delivery',
                  referenceType: 'order',
                  referenceId: po.order.id,
                });
              }
            }
          }

          // 3b. Auto-close trip when tanker departed >= 35m and returned within 10m circular perimeter of factory
          if (tr.status === 'in_progress' && actualPts.length >= 2) {
            let maxDistFromFactory = 0;
            for (const pt of actualPts) {
              const dM = haversineMeters(
                pt.latitude,
                pt.longitude,
                factory.latitude,
                factory.longitude
              );
              if (dM > maxDistFromFactory) maxDistFromFactory = dM;
            }
            const lastPt = actualPts[actualPts.length - 1];
            const latestDistFromFactory = haversineMeters(
              lastPt.latitude,
              lastPt.longitude,
              factory.latitude,
              factory.longitude
            );
            if (
              maxDistFromFactory >= FACTORY_DEPARTURE_CONFIRM_METERS &&
              latestDistFromFactory <= FACTORY_RETURN_RADIUS_METERS
            ) {
              await db.transaction(async (tx) => {
                await tx
                  .insert(gpsLogs)
                  .values({
                    clientEventId: `auto-return-${tId}`,
                    tripId: tId,
                    driverId: tr.driverId,
                    latitude: lastPt.latitude,
                    longitude: lastPt.longitude,
                    speedKmh: 0,
                    eventType: 'trip_end',
                    deviceRecordedAt: lastPt.deviceRecordedAt,
                    serverReceivedAt: new Date(),
                  })
                  .onConflictDoNothing({ target: gpsLogs.clientEventId });

                await tx
                  .update(trips)
                  .set({
                    status: 'completed',
                    endedAt: lastPt.deviceRecordedAt,
                    endLat: lastPt.latitude,
                    endLng: lastPt.longitude,
                    updatedAt: new Date(),
                  })
                  .where(eq(trips.id, tId));

                await tx
                  .update(tankers)
                  .set({ status: 'available', updatedAt: new Date() })
                  .where(eq(tankers.id, tr.tankerId));
              });

              autoClosedTripIds.push(tId);
              await notifyAdmins(
                `عودة تلقائية وإغلاق الرحلة #${tr.tripNumber}`,
                `عاد الوايت إلى محيط المصنع (ضمن ${FACTORY_RETURN_RADIUS_METERS} أمتار دائرية) وتم تسجيل العودة وإغلاق الرحلة ومسارها تلقائياً.`,
                'trip_status',
                'trip',
                tId
              );
            }
          }
        }
      }

      const seqNumbers = gpsItems
        .map((g) => parseOptionalSequenceNumber(g.sequenceNumber))
        .filter((s): s is number => s !== null);
      const oldestSequenceNumber = seqNumbers.length > 0 ? Math.min(...seqNumbers) : null;
      const newestSequenceNumber = seqNumbers.length > 0 ? Math.max(...seqNumbers) : null;

      const diagnostics = {
        tripIds: touchedTripIds,
        receivedGpsCount: gpsItems.length,
        oldestSequenceNumber,
        newestSequenceNumber,
        confirmedGpsCount: syncedGpsIds.length,
        httpStatus: 200,
        rejected: gpsRejected,
      };

      console.info('[MIYAH-FIFO-SYNC][SERVER]', {
        driverId: driverIdScope,
        ...diagnostics,
      });

      return {
        syncedGpsIds,
        syncedDeliveryIds,
        syncedCustomerIds,
        syncedOrderIds,
        autoClosedTripIds,
        autoDeliveredOrderIds,
        errors,
        diagnostics,
        serverTime: new Date().toISOString(),
      };
      });

      res.json(syncPayload);
    } catch (error) {
      handleErr(res, error, 'تعذر تنفيذ المزامنة');
    }
  }
);

// ==================== ADMIN GPS TRACKING & ROUTE ANALYSIS ====================

function calcDistanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

apiRouter.get('/admin/gps/live', requireRole('admin'), async (_req, res) => {
  try {
    const activeTrips = await db
      .select({
        trip: trips,
        driverName: drivers.fullName,
        driverPhone: drivers.phone,
        tankerName: tankers.name,
        tankerCapacity: tankers.capacityLiters,
      })
      .from(trips)
      .innerJoin(drivers, eq(trips.driverId, drivers.id))
      .innerJoin(tankers, eq(trips.tankerId, tankers.id))
      .where(eq(trips.status, 'in_progress'))
      .orderBy(desc(trips.startedAt));

    const factoryFundamentals = await getFactoryFundamentals();
    const results = [];
    for (const row of activeTrips) {
      const tripLogsAsc = await db
        .select()
        .from(gpsLogs)
        .where(eq(gpsLogs.tripId, row.trip.id))
        .orderBy(sql`${gpsLogs.sequenceNumber} ASC NULLS LAST`, asc(gpsLogs.deviceRecordedAt));

      const metrics = computeRouteMetrics(
        tripLogsAsc,
        factoryFundamentals.dieselLitersPer100Km
      );
      const lastPoint = tripLogsAsc.length > 0 ? tripLogsAsc[tripLogsAsc.length - 1] : null;
      const gpsOffCount = tripLogsAsc.filter((p) => p.eventType === 'gps_off').length;
      const stopCount = tripLogsAsc.filter(
        (p) => p.eventType === 'stop_start' || p.eventType === 'stop_end'
      ).length;
      const lastRecordedMs = lastPoint ? new Date(lastPoint.deviceRecordedAt).getTime() : 0;
      const gpsOffActive =
        lastPoint?.eventType === 'gps_off' ||
        (lastRecordedMs > 0 && Date.now() - lastRecordedMs > 120000);

      results.push({
        tripId: row.trip.id,
        tripNumber: row.trip.tripNumber,
        driverName: row.driverName,
        driverPhone: row.driverPhone,
        tankerName: row.tankerName,
        tankerCapacity: row.tankerCapacity,
        assignedTotalLiters: row.trip.assignedTotalLiters,
        deliveredTotalLiters: row.trip.deliveredTotalLiters,
        startedAt: row.trip.startedAt,
        gpsOffActive,
        gpsOffCount,
        stopCount,
        distanceKm: metrics.distanceKm,
        dieselLiters: metrics.dieselLiters,
        dieselRatePer100Km: metrics.dieselRatePer100Km,
        lastLocation: lastPoint,
      });
    }

    res.json(results);
  } catch (error) {
    handleErr(res, error, 'تعذر تحميل التتبع المباشر');
  }
});

// Returns customer home tank locations classified by live order state:
// Red = active requested order, Green = delivered order (last 48h), Gray = normal customer location
apiRouter.get('/admin/gps/map-snapshot', requireRole('admin'), async (_req, res) => {
  try {
    const activeStatuses = [
      'new',
      'under_review',
      'approved',
      'assigned',
      'in_transit',
      'partially_delivered',
    ];

    const recentSince = new Date(Date.now() - 48 * 60 * 60 * 1000);

    const [allCustomers, activeOrderRows, deliveredOrderRows] = await Promise.all([
      db
        .select({
          id: customers.id,
          fullName: customers.fullName,
          phone: customers.phone,
          areaName: areas.name,
          detailedAddress: customers.detailedAddress,
          latitude: customers.latitude,
          longitude: customers.longitude,
          tankCapacityLiters: customers.tankCapacityLiters,
        })
        .from(customers)
        .leftJoin(areas, eq(customers.areaId, areas.id))
        .where(eq(customers.isActive, true)),
      db
        .select({
          orderId: orders.id,
          orderNumber: orders.orderNumber,
          customerId: orders.customerId,
          customerName: customers.fullName,
          customerPhone: customers.phone,
          areaName: areas.name,
          requestedLiters: orders.requestedLiters,
          remainingLiters: orders.remainingLiters,
          status: orders.status,
          deliveryAddress: orders.deliveryAddress,
          deliveryLat: orders.deliveryLat,
          deliveryLng: orders.deliveryLng,
          custLat: customers.latitude,
          custLng: customers.longitude,
          createdAt: orders.createdAt,
        })
        .from(orders)
        .innerJoin(customers, eq(orders.customerId, customers.id))
        .leftJoin(areas, eq(orders.areaId, areas.id))
        .where(inArray(orders.status, activeStatuses))
        .orderBy(desc(orders.createdAt)),
      db
        .select({
          orderId: orders.id,
          orderNumber: orders.orderNumber,
          customerId: orders.customerId,
          customerName: customers.fullName,
          customerPhone: customers.phone,
          areaName: areas.name,
          deliveredLiters: orders.deliveredLiters,
          deliveryAddress: orders.deliveryAddress,
          deliveryLat: orders.deliveryLat,
          deliveryLng: orders.deliveryLng,
          custLat: customers.latitude,
          custLng: customers.longitude,
          updatedAt: orders.updatedAt,
        })
        .from(orders)
        .innerJoin(customers, eq(orders.customerId, customers.id))
        .leftJoin(areas, eq(orders.areaId, areas.id))
        .where(and(eq(orders.status, 'delivered'), gte(orders.updatedAt, recentSince)))
        .orderBy(desc(orders.updatedAt)),
    ]);

    const requestedCustomerIds = new Set<number>();
    const deliveredCustomerIds = new Set<number>();

    const requestedOrders = activeOrderRows
      .map((o) => {
        const lat = o.deliveryLat ?? o.custLat;
        const lng = o.deliveryLng ?? o.custLng;
        if (lat === null || lng === null) return null;
        requestedCustomerIds.add(o.customerId);
        return {
          orderId: o.orderId,
          orderNumber: o.orderNumber,
          customerId: o.customerId,
          customerName: o.customerName,
          customerPhone: o.customerPhone,
          areaName: o.areaName || 'غير محددة',
          requestedLiters: o.requestedLiters,
          remainingLiters: o.remainingLiters,
          status: o.status,
          deliveryAddress: o.deliveryAddress,
          latitude: lat,
          longitude: lng,
          createdAt: o.createdAt,
        };
      })
      .filter(Boolean);

    const deliveredOrders = deliveredOrderRows
      .map((o) => {
        if (requestedCustomerIds.has(o.customerId) || deliveredCustomerIds.has(o.customerId)) {
          return null;
        }
        const lat = o.deliveryLat ?? o.custLat;
        const lng = o.deliveryLng ?? o.custLng;
        if (lat === null || lng === null) return null;
        deliveredCustomerIds.add(o.customerId);
        return {
          orderId: o.orderId,
          orderNumber: o.orderNumber,
          customerId: o.customerId,
          customerName: o.customerName,
          customerPhone: o.customerPhone,
          areaName: o.areaName || 'غير محددة',
          deliveredLiters: o.deliveredLiters,
          deliveryAddress: o.deliveryAddress,
          latitude: lat,
          longitude: lng,
          deliveredAt: o.updatedAt,
        };
      })
      .filter(Boolean);

    const normalCustomers = allCustomers
      .filter(
        (c) =>
          c.latitude !== null &&
          c.longitude !== null &&
          !requestedCustomerIds.has(c.id) &&
          !deliveredCustomerIds.has(c.id)
      )
      .map((c) => ({
        customerId: c.id,
        fullName: c.fullName,
        phone: c.phone,
        areaName: c.areaName || 'غير محددة',
        detailedAddress: c.detailedAddress,
        tankCapacityLiters: c.tankCapacityLiters,
        latitude: c.latitude!,
        longitude: c.longitude!,
      }));

    res.json({
      requestedOrders,
      deliveredOrders,
      normalCustomers,
    });
  } catch (error) {
    handleErr(res, error, 'تعذر تحميل خريطة خزانات الزبائن');
  }
});

apiRouter.get('/admin/gps/trips/:tripId', requireRole('admin'), async (req, res) => {
  try {
    const tripId = Number(req.params.tripId);
    const [tripRow] = await db
      .select({
        trip: trips,
        driverName: drivers.fullName,
        tankerName: tankers.name,
      })
      .from(trips)
      .innerJoin(drivers, eq(trips.driverId, drivers.id))
      .innerJoin(tankers, eq(trips.tankerId, tankers.id))
      .where(eq(trips.id, tripId))
      .limit(1);

    if (!tripRow) {
      return res.status(404).json({ error: 'الرحلة غير موجودة' });
    }

    const [points, linkedOrderRows] = await Promise.all([
      db
        .select()
        .from(gpsLogs)
        .where(eq(gpsLogs.tripId, tripId))
        .orderBy(sql`${gpsLogs.sequenceNumber} ASC NULLS LAST`, asc(gpsLogs.deviceRecordedAt)),
      db
        .select({
          orderId: orders.id,
          orderNumber: orders.orderNumber,
          customerName: customers.fullName,
          customerPhone: customers.phone,
          areaName: areas.name,
          requestedLiters: orders.requestedLiters,
          deliveredLiters: orders.deliveredLiters,
          remainingLiters: orders.remainingLiters,
          orderStatus: orders.status,
          allocatedLiters: tripOrders.allocatedLiters,
          deliveryAddress: orders.deliveryAddress,
          deliveryLat: orders.deliveryLat,
          deliveryLng: orders.deliveryLng,
          custLat: customers.latitude,
          custLng: customers.longitude,
        })
        .from(tripOrders)
        .innerJoin(orders, eq(tripOrders.orderId, orders.id))
        .innerJoin(customers, eq(orders.customerId, customers.id))
        .leftJoin(areas, eq(orders.areaId, areas.id))
        .where(eq(tripOrders.tripId, tripId))
        .orderBy(asc(tripOrders.sequenceOrder)),
    ]);

    // 1. Extract Stops with accurate start, end, and duration
    const stops: Array<{
      latitude: number;
      longitude: number;
      startedAt: string;
      endedAt: string | null;
      durationSeconds: number;
      isOngoing: boolean;
      eventType: string;
    }> = [];

    let openStop: {
      latitude: number;
      longitude: number;
      startedMs: number;
    } | null = null;

    // 2. Extract GPS-Off / Signal-Lost incidents with exact outage duration
    const gpsOffEvents: Array<{
      latitude: number;
      longitude: number;
      startedAt: string;
      endedAt: string | null;
      durationSeconds: number;
      isOngoing: boolean;
      reason: 'gps_disabled' | 'signal_gap';
    }> = [];

    let openGpsOff: {
      latitude: number;
      longitude: number;
      startedMs: number;
    } | null = null;

    let prevRealPoint: (typeof points)[number] | null = null;
    // Fallback stationary cluster detector when raw track points exist without explicit stop_start/stop_end
    let clusterAnchor: { lat: number; lng: number; sinceMs: number; lastMs: number } | null = null;
    let hasExplicitStopEvents = points.some(
      (p) => p.eventType === 'stop_start' || p.eventType === 'stop_end'
    );

    for (const p of points) {
      const pMs = new Date(p.deviceRecordedAt).getTime();

      if (p.eventType === 'gps_off') {
        if (!openGpsOff) {
          openGpsOff = {
            latitude: p.latitude,
            longitude: p.longitude,
            startedMs: pMs,
          };
        }
        continue;
      }

      if (p.eventType === 'gps_on') {
        if (openGpsOff) {
          const dur =
            p.stopDurationSeconds ??
            Math.max(1, Math.round((pMs - openGpsOff.startedMs) / 1000));
          gpsOffEvents.push({
            latitude: openGpsOff.latitude,
            longitude: openGpsOff.longitude,
            startedAt: new Date(openGpsOff.startedMs).toISOString(),
            endedAt: new Date(pMs).toISOString(),
            durationSeconds: dur,
            isOngoing: false,
            reason: 'gps_disabled',
          });
          openGpsOff = null;
        } else if (p.stopDurationSeconds && p.stopDurationSeconds > 0) {
          gpsOffEvents.push({
            latitude: p.latitude,
            longitude: p.longitude,
            startedAt: new Date(pMs - p.stopDurationSeconds * 1000).toISOString(),
            endedAt: new Date(pMs).toISOString(),
            durationSeconds: p.stopDurationSeconds,
            isOngoing: false,
            reason: 'gps_disabled',
          });
        }
        prevRealPoint = p;
        continue;
      }

      // If a real fix arrived while openGpsOff was still open without explicit gps_on, close it
      if (openGpsOff) {
        const dur = Math.max(1, Math.round((pMs - openGpsOff.startedMs) / 1000));
        gpsOffEvents.push({
          latitude: openGpsOff.latitude,
          longitude: openGpsOff.longitude,
          startedAt: new Date(openGpsOff.startedMs).toISOString(),
          endedAt: new Date(pMs).toISOString(),
          durationSeconds: dur,
          isOngoing: false,
          reason: 'gps_disabled',
        });
        openGpsOff = null;
      } else if (prevRealPoint && p.eventType !== 'trip_start') {
        // Detect unexplained GPS signal outage gap (>= 3 minutes) between consecutive fixes
        const gapSec = Math.round(
          (pMs - new Date(prevRealPoint.deviceRecordedAt).getTime()) / 1000
        );
        const movedDist = calcDistanceMeters(
          prevRealPoint.latitude,
          prevRealPoint.longitude,
          p.latitude,
          p.longitude
        );
        if (gapSec >= 180 && movedDist >= 80 && !openStop) {
          gpsOffEvents.push({
            latitude: prevRealPoint.latitude,
            longitude: prevRealPoint.longitude,
            startedAt: new Date(prevRealPoint.deviceRecordedAt).toISOString(),
            endedAt: new Date(pMs).toISOString(),
            durationSeconds: gapSec,
            isOngoing: false,
            reason: 'signal_gap',
          });
        }
      }

      // Explicit stop pairing
      if (p.eventType === 'stop_start') {
        const startedMs = pMs - (p.stopDurationSeconds || 0) * 1000;
        openStop = {
          latitude: p.latitude,
          longitude: p.longitude,
          startedMs,
        };
      } else if (p.eventType === 'stop_end') {
        if (openStop) {
          const dur =
            p.stopDurationSeconds ??
            Math.max(1, Math.round((pMs - openStop.startedMs) / 1000));
          stops.push({
            latitude: openStop.latitude,
            longitude: openStop.longitude,
            startedAt: new Date(openStop.startedMs).toISOString(),
            endedAt: new Date(pMs).toISOString(),
            durationSeconds: dur,
            isOngoing: false,
            eventType: 'stop',
          });
          openStop = null;
        } else {
          const dur = p.stopDurationSeconds ?? 0;
          stops.push({
            latitude: p.latitude,
            longitude: p.longitude,
            startedAt: new Date(pMs - dur * 1000).toISOString(),
            endedAt: new Date(pMs).toISOString(),
            durationSeconds: dur,
            isOngoing: false,
            eventType: 'stop',
          });
        }
      } else if (p.eventType === 'delivery') {
        stops.push({
          latitude: p.latitude,
          longitude: p.longitude,
          startedAt: new Date(pMs).toISOString(),
          endedAt: new Date(pMs).toISOString(),
          durationSeconds: p.stopDurationSeconds ?? 0,
          isOngoing: false,
          eventType: 'delivery',
        });
      }

      // Fallback cluster stop detection if no explicit stop events were emitted
      if (!hasExplicitStopEvents) {
        if (!clusterAnchor) {
          clusterAnchor = { lat: p.latitude, lng: p.longitude, sinceMs: pMs, lastMs: pMs };
        } else {
          const dist = calcDistanceMeters(
            clusterAnchor.lat,
            clusterAnchor.lng,
            p.latitude,
            p.longitude
          );
          if (dist < 30) {
            clusterAnchor.lastMs = pMs;
          } else {
            const dur = Math.round((clusterAnchor.lastMs - clusterAnchor.sinceMs) / 1000);
            if (dur >= 60) {
              stops.push({
                latitude: clusterAnchor.lat,
                longitude: clusterAnchor.lng,
                startedAt: new Date(clusterAnchor.sinceMs).toISOString(),
                endedAt: new Date(clusterAnchor.lastMs).toISOString(),
                durationSeconds: dur,
                isOngoing: false,
                eventType: 'stop',
              });
            }
            clusterAnchor = { lat: p.latitude, lng: p.longitude, sinceMs: pMs, lastMs: pMs };
          }
        }
      }

      prevRealPoint = p;
    }

    // Close trailing open stop or cluster
    const endBoundMs = tripRow.trip.endedAt
      ? new Date(tripRow.trip.endedAt).getTime()
      : Date.now();
    if (openStop) {
      const dur = Math.max(1, Math.round((endBoundMs - openStop.startedMs) / 1000));
      stops.push({
        latitude: openStop.latitude,
        longitude: openStop.longitude,
        startedAt: new Date(openStop.startedMs).toISOString(),
        endedAt: tripRow.trip.endedAt ? new Date(tripRow.trip.endedAt).toISOString() : null,
        durationSeconds: dur,
        isOngoing: tripRow.trip.status === 'in_progress',
        eventType: 'stop',
      });
    } else if (!hasExplicitStopEvents && clusterAnchor) {
      const dur = Math.round((clusterAnchor.lastMs - clusterAnchor.sinceMs) / 1000);
      if (dur >= 60) {
        stops.push({
          latitude: clusterAnchor.lat,
          longitude: clusterAnchor.lng,
          startedAt: new Date(clusterAnchor.sinceMs).toISOString(),
          endedAt: new Date(clusterAnchor.lastMs).toISOString(),
          durationSeconds: dur,
          isOngoing: false,
          eventType: 'stop',
        });
      }
    }

    // Close trailing open GPS-off incident
    if (openGpsOff) {
      const dur = Math.max(1, Math.round((endBoundMs - openGpsOff.startedMs) / 1000));
      gpsOffEvents.push({
        latitude: openGpsOff.latitude,
        longitude: openGpsOff.longitude,
        startedAt: new Date(openGpsOff.startedMs).toISOString(),
        endedAt: tripRow.trip.endedAt ? new Date(tripRow.trip.endedAt).toISOString() : null,
        durationSeconds: dur,
        isOngoing: tripRow.trip.status === 'in_progress',
        reason: 'gps_disabled',
      });
    }

    const totalStopSeconds = stops
      .filter((s) => s.eventType !== 'delivery')
      .reduce((acc, s) => acc + s.durationSeconds, 0);
    const totalGpsOffSeconds = gpsOffEvents.reduce((acc, e) => acc + e.durationSeconds, 0);

    const durationSeconds =
      tripRow.trip.startedAt && tripRow.trip.endedAt
        ? Math.max(
            0,
            Math.round(
              (new Date(tripRow.trip.endedAt).getTime() -
                new Date(tripRow.trip.startedAt).getTime()) /
                1000
            )
          )
        : tripRow.trip.startedAt
        ? Math.max(
            0,
            Math.round((Date.now() - new Date(tripRow.trip.startedAt).getTime()) / 1000)
          )
        : 0;

    const tripOrderPins = linkedOrderRows.map((o) => ({
      orderId: o.orderId,
      orderNumber: o.orderNumber,
      customerName: o.customerName,
      customerPhone: o.customerPhone,
      areaName: o.areaName || 'غير محددة',
      requestedLiters: o.requestedLiters,
      deliveredLiters: o.deliveredLiters,
      remainingLiters: o.remainingLiters,
      allocatedLiters: o.allocatedLiters,
      orderStatus: o.orderStatus,
      deliveryAddress: o.deliveryAddress,
      latitude: o.deliveryLat ?? o.custLat,
      longitude: o.deliveryLng ?? o.custLng,
    }));

    const factoryFundamentals = await getFactoryFundamentals();
    const routeMetrics = computeRouteMetrics(
      points,
      factoryFundamentals.dieselLitersPer100Km
    );

    res.json({
      trip: tripRow.trip,
      driverName: tripRow.driverName,
      tankerName: tripRow.tankerName,
      points,
      actualRoutePath: routeMetrics.actualPath,
      distanceKm: routeMetrics.distanceKm,
      dieselLiters: routeMetrics.dieselLiters,
      dieselRatePer100Km: routeMetrics.dieselRatePer100Km,
      stops,
      gpsOffEvents,
      tripOrders: tripOrderPins,
      totalStopSeconds,
      totalGpsOffSeconds,
      lastKnownLocation: points.length > 0 ? points[points.length - 1] : null,
      durationSeconds,
    });
  } catch (error) {
    handleErr(res, error, 'تعذر تحميل مسار الرحلة');
  }
});

// ==================== PAYMENTS & ACCOUNTS ====================

apiRouter.get('/admin/payments', requireRole('admin'), async (_req, res) => {
  try {
    const rows = await db
      .select({
        payment: payments,
        orderNumber: orders.orderNumber,
        customerName: customers.fullName,
        driverName: drivers.fullName,
        tripNumber: trips.tripNumber,
      })
      .from(payments)
      .innerJoin(orders, eq(payments.orderId, orders.id))
      .innerJoin(customers, eq(orders.customerId, customers.id))
      .leftJoin(drivers, eq(payments.driverId, drivers.id))
      .leftJoin(trips, eq(payments.tripId, trips.id))
      .orderBy(desc(payments.collectedAt))
      .limit(200);

    res.json(
      rows.map((r) => ({
        ...r.payment,
        amount: Number(r.payment.amount),
        orderTotalSnapshot: Number(r.payment.orderTotalSnapshot),
        remainingAfterPayment: Number(r.payment.remainingAfterPayment),
        orderNumber: r.orderNumber,
        customerName: r.customerName,
        driverName: r.driverName ?? 'تحصيل مباشر بالإدارة',
        tripNumber: r.tripNumber ?? '—',
      }))
    );
  } catch (error) {
    handleErr(res, error, 'تعذر تحميل سجل المدفوعات');
  }
});

apiRouter.post('/admin/payments', requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const { orderId, amount, driverId, tripId, isOverpaymentAuthorized, overpaymentReason } =
      req.body;
    const payAmount = Number(amount);
    if (!orderId || !Number.isFinite(payAmount) || payAmount <= 0) {
      return res.status(400).json({ error: 'بيانات الدفعة غير صالحة' });
    }

    const saved = await db.transaction(async (tx) => {
      const [ord] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, Number(orderId)))
        .limit(1);
      if (!ord) throw new Error('الطلب غير موجود');

      const total = Number(ord.totalAmount);
      const paid = Number(ord.paidAmount);
      const remaining = Math.max(0, Number((total - paid).toFixed(2)));

      if (payAmount > remaining + 0.01) {
        if (!isOverpaymentAuthorized || !overpaymentReason || String(overpaymentReason).trim().length < 4) {
          throw new Error(
            `المبلغ (${payAmount}) أكبر من المستحق (${remaining}). لا يسمح بتسجيل تحصيل أكبر من المستحق دون تفويض إداري وتوثيق السبب.`
          );
        }
      }

      const newPaid = Number((paid + payAmount).toFixed(2));
      const remainingAfter = Math.max(0, Number((total - newPaid).toFixed(2)));

      const [p] = await tx
        .insert(payments)
        .values({
          orderId: ord.id,
          tripId: tripId ? Number(tripId) : null,
          driverId: driverId ? Number(driverId) : null,
          amount: payAmount.toFixed(2),
          orderTotalSnapshot: ord.totalAmount,
          remainingAfterPayment: remainingAfter.toFixed(2),
          paymentMethod: 'cash_on_delivery',
          isOverpaymentAuthorized: Boolean(isOverpaymentAuthorized && payAmount > remaining + 0.01),
          overpaymentReason: overpaymentReason ? String(overpaymentReason).trim() : null,
          collectedAt: new Date(),
          recordedBy: req.profile!.id,
        })
        .returning();

      await tx
        .update(orders)
        .set({ paidAmount: newPaid.toFixed(2), updatedAt: new Date() })
        .where(eq(orders.id, ord.id));

      if (payAmount > remaining + 0.01) {
        await tx.insert(auditLogs).values({
          actorProfileId: req.profile!.id,
          action: 'overpayment_authorized',
          entityType: 'payment',
          entityId: p.id,
          oldValue: { paidAmount: paid, remainingDue: remaining },
          newValue: { addedAmount: payAmount, newPaidAmount: newPaid },
          reason: String(overpaymentReason).trim(),
        });
      }

      return p;
    });

    res.status(201).json(saved);
  } catch (error) {
    handleErr(res, error, 'تعذر تسجيل الدفعة');
  }
});

// ==================== EXPENSES ====================

apiRouter.get('/admin/expenses', requireRole('admin'), async (_req, res) => {
  try {
    const rows = await db
      .select({
        expense: expenses,
        tankerName: tankers.name,
        tripNumber: trips.tripNumber,
        recorderName: profiles.fullName,
      })
      .from(expenses)
      .leftJoin(tankers, eq(expenses.tankerId, tankers.id))
      .leftJoin(trips, eq(expenses.tripId, trips.id))
      .innerJoin(profiles, eq(expenses.recordedBy, profiles.id))
      .orderBy(desc(expenses.expenseDate), desc(expenses.createdAt))
      .limit(200);

    res.json(
      rows.map((r) => ({
        ...r.expense,
        amount: Number(r.expense.amount),
        tankerName: r.tankerName ?? null,
        tripNumber: r.tripNumber ?? null,
        recorderName: r.recorderName,
      }))
    );
  } catch (error) {
    handleErr(res, error, 'تعذر تحميل المصروفات');
  }
});

apiRouter.post('/admin/expenses', requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const { expenseType, amount, expenseDate, description, tankerId, tripId } = req.body;
    const validTypes = ['fuel', 'maintenance', 'wages', 'operational', 'other'];
    if (!validTypes.includes(expenseType)) {
      return res.status(400).json({ error: 'نوع المصروف غير صالح' });
    }
    const val = Number(amount);
    if (!Number.isFinite(val) || val <= 0) {
      return res.status(400).json({ error: 'قيمة المصروف غير صالحة' });
    }
    if (!description || !String(description).trim()) {
      return res.status(400).json({ error: 'وصف المصروف مطلوب' });
    }

    const [created] = await db
      .insert(expenses)
      .values({
        expenseType,
        amount: val.toFixed(2),
        expenseDate: expenseDate || new Date().toISOString().slice(0, 10),
        description: String(description).trim(),
        tankerId: tankerId ? Number(tankerId) : null,
        tripId: tripId ? Number(tripId) : null,
        recordedBy: req.profile!.id,
      })
      .returning();

    res.status(201).json({ ...created, amount: Number(created.amount) });
  } catch (error) {
    handleErr(res, error, 'تعذر تسجيل المصروف');
  }
});

apiRouter.delete('/admin/expenses/:id', requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const [existing] = await db.select().from(expenses).where(eq(expenses.id, id)).limit(1);
    if (!existing) {
      return res.status(404).json({ error: 'المصروف غير موجود' });
    }
    await db.delete(expenses).where(eq(expenses.id, id));
    await createAudit(req.profile!.id, 'expense_deleted', 'expense', id, existing, null);
    res.json({ ok: true });
  } catch (error) {
    handleErr(res, error, 'تعذر حذف المصروف');
  }
});

// ==================== REAL REPORTS (ZERO FAKE DATA) ====================

apiRouter.get('/admin/reports/daily', requireRole('admin'), async (req, res) => {
  try {
    const dateStr =
      typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
        ? req.query.date
        : new Date().toISOString().slice(0, 10);

    const startOfDay = new Date(`${dateStr}T00:00:00.000Z`);
    const endOfDay = new Date(`${dateStr}T23:59:59.999Z`);

    const [dayOrders, dayDeliveries, dayPayments, dayTrips, dayExpenses] = await Promise.all([
      db
        .select()
        .from(orders)
        .where(and(gte(orders.createdAt, startOfDay), lte(orders.createdAt, endOfDay))),
      db
        .select({
          delivery: deliveries,
          driverName: drivers.fullName,
          tankerId: trips.tankerId,
        })
        .from(deliveries)
        .innerJoin(drivers, eq(deliveries.driverId, drivers.id))
        .innerJoin(trips, eq(deliveries.tripId, trips.id))
        .where(
          and(
            gte(deliveries.deviceRecordedAt, startOfDay),
            lte(deliveries.deviceRecordedAt, endOfDay)
          )
        ),
      db
        .select()
        .from(payments)
        .where(and(gte(payments.collectedAt, startOfDay), lte(payments.collectedAt, endOfDay))),
      db
        .select({
          trip: trips,
          driverName: drivers.fullName,
          tankerName: tankers.name,
          tankerCapacity: tankers.capacityLiters,
        })
        .from(trips)
        .innerJoin(drivers, eq(trips.driverId, drivers.id))
        .innerJoin(tankers, eq(trips.tankerId, tankers.id))
        .where(and(gte(trips.createdAt, startOfDay), lte(trips.createdAt, endOfDay))),
      db.select().from(expenses).where(eq(expenses.expenseDate, dateStr)),
    ]);

    const totalOrders = dayOrders.length;
    const completedOrders = dayOrders.filter((o) => o.status === 'delivered').length;
    const cancelledOrders = dayOrders.filter((o) =>
      ['cancelled', 'rejected'].includes(o.status)
    ).length;

    const validOrders = dayOrders.filter((o) => !['cancelled', 'rejected'].includes(o.status));
    const totalSales = validOrders.reduce((s, o) => s + Number(o.totalAmount), 0);
    const totalCollected = dayPayments.reduce((s, p) => s + Number(p.amount), 0);
    const totalRemaining = validOrders.reduce(
      (s, o) => s + Math.max(0, Number(o.totalAmount) - Number(o.paidAmount)),
      0
    );
    const totalLitersDistributed = dayDeliveries.reduce(
      (s, d) => s + d.delivery.deliveredLiters,
      0
    );
    const totalExpenses = dayExpenses.reduce((s, e) => s + Number(e.amount), 0);

    // Driver performance
    const driverPerfMap = new Map<
      number,
      { driverId: number; driverName: string; trips: number; liters: number; collected: number }
    >();
    for (const t of dayTrips) {
      const curr = driverPerfMap.get(t.trip.driverId) || {
        driverId: t.trip.driverId,
        driverName: t.driverName,
        trips: 0,
        liters: 0,
        collected: 0,
      };
      curr.trips += 1;
      driverPerfMap.set(t.trip.driverId, curr);
    }
    for (const d of dayDeliveries) {
      const curr = driverPerfMap.get(d.delivery.driverId) || {
        driverId: d.delivery.driverId,
        driverName: d.driverName,
        trips: 0,
        liters: 0,
        collected: 0,
      };
      curr.liters += d.delivery.deliveredLiters;
      curr.collected += Number(d.delivery.cashCollected);
      driverPerfMap.set(d.delivery.driverId, curr);
    }

    // Tanker performance
    const tankerPerfMap = new Map<
      number,
      {
        tankerId: number;
        tankerName: string;
        capacityLiters: number;
        trips: number;
        assignedLiters: number;
        deliveredLiters: number;
      }
    >();
    for (const t of dayTrips) {
      const curr = tankerPerfMap.get(t.trip.tankerId) || {
        tankerId: t.trip.tankerId,
        tankerName: t.tankerName,
        capacityLiters: t.tankerCapacity,
        trips: 0,
        assignedLiters: 0,
        deliveredLiters: 0,
      };
      curr.trips += 1;
      curr.assignedLiters += t.trip.assignedTotalLiters;
      curr.deliveredLiters += t.trip.deliveredTotalLiters;
      tankerPerfMap.set(t.trip.tankerId, curr);
    }

    res.json({
      date: dateStr,
      totalOrders,
      completedOrders,
      cancelledOrders,
      totalLitersDistributed,
      totalSales,
      totalCollected,
      totalRemaining,
      tripCount: dayTrips.length,
      totalExpenses,
      netOperating: totalCollected - totalExpenses,
      driverPerformance: Array.from(driverPerfMap.values()),
      tankerPerformance: Array.from(tankerPerfMap.values()),
    });
  } catch (error) {
    handleErr(res, error, 'تعذر إعداد التقرير اليومي');
  }
});

apiRouter.get('/admin/reports/monthly', requireRole('admin'), async (req, res) => {
  try {
    const monthStr =
      typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month)
        ? req.query.month
        : new Date().toISOString().slice(0, 7);

    const [y, m] = monthStr.split('-').map(Number);
    const startOfMonth = new Date(Date.UTC(y, m - 1, 1, 0, 0, 0, 0));
    const endOfMonth = new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));
    const startDateText = `${monthStr}-01`;
    const endDateText = `${monthStr}-${String(endOfMonth.getUTCDate()).padStart(2, '0')}`;

    const [monthOrders, monthPayments, monthTrips, monthExpenses] = await Promise.all([
      db
        .select({
          order: orders,
          areaName: areas.name,
          customerName: customers.fullName,
          customerPhone: customers.phone,
        })
        .from(orders)
        .innerJoin(areas, eq(orders.areaId, areas.id))
        .innerJoin(customers, eq(orders.customerId, customers.id))
        .where(and(gte(orders.createdAt, startOfMonth), lte(orders.createdAt, endOfMonth))),
      db
        .select()
        .from(payments)
        .where(and(gte(payments.collectedAt, startOfMonth), lte(payments.collectedAt, endOfMonth))),
      db
        .select({
          trip: trips,
          tankerName: tankers.name,
          tankerCapacity: tankers.capacityLiters,
          driverName: drivers.fullName,
        })
        .from(trips)
        .innerJoin(tankers, eq(trips.tankerId, tankers.id))
        .innerJoin(drivers, eq(trips.driverId, drivers.id))
        .where(and(gte(trips.createdAt, startOfMonth), lte(trips.createdAt, endOfMonth))),
      db
        .select()
        .from(expenses)
        .where(and(gte(expenses.expenseDate, startDateText), lte(expenses.expenseDate, endDateText))),
    ]);

    const validOrders = monthOrders.filter(
      (r) => !['cancelled', 'rejected'].includes(r.order.status)
    );
    const totalSales = validOrders.reduce((s, r) => s + Number(r.order.totalAmount), 0);
    const totalLiters = validOrders.reduce((s, r) => s + r.order.deliveredLiters, 0);
    const totalCollected = monthPayments.reduce((s, p) => s + Number(p.amount), 0);
    const activeCustomersCount = new Set(validOrders.map((r) => r.order.customerId)).size;

    // Top Areas
    const areaMap = new Map<string, { areaName: string; orderCount: number; liters: number; sales: number }>();
    for (const r of validOrders) {
      const cur = areaMap.get(r.areaName) || {
        areaName: r.areaName,
        orderCount: 0,
        liters: 0,
        sales: 0,
      };
      cur.orderCount += 1;
      cur.liters += r.order.deliveredLiters;
      cur.sales += Number(r.order.totalAmount);
      areaMap.set(r.areaName, cur);
    }

    // Top Customers
    const custMap = new Map<
      number,
      { customerName: string; customerPhone: string; orderCount: number; liters: number; sales: number }
    >();
    for (const r of validOrders) {
      const cur = custMap.get(r.order.customerId) || {
        customerName: r.customerName,
        customerPhone: r.customerPhone,
        orderCount: 0,
        liters: 0,
        sales: 0,
      };
      cur.orderCount += 1;
      cur.liters += r.order.deliveredLiters;
      cur.sales += Number(r.order.totalAmount);
      custMap.set(r.order.customerId, cur);
    }

    // Tanker & Driver comparisons
    const tankerMap = new Map<
      number,
      { tankerName: string; capacityLiters: number; trips: number; assignedLiters: number; deliveredLiters: number }
    >();
    const driverMap = new Map<
      number,
      { driverName: string; trips: number; deliveredLiters: number }
    >();
    for (const t of monthTrips) {
      if (t.trip.status === 'cancelled') continue;
      const tk = tankerMap.get(t.trip.tankerId) || {
        tankerName: t.tankerName,
        capacityLiters: t.tankerCapacity,
        trips: 0,
        assignedLiters: 0,
        deliveredLiters: 0,
      };
      tk.trips += 1;
      tk.assignedLiters += t.trip.assignedTotalLiters;
      tk.deliveredLiters += t.trip.deliveredTotalLiters;
      tankerMap.set(t.trip.tankerId, tk);

      const dr = driverMap.get(t.trip.driverId) || {
        driverName: t.driverName,
        trips: 0,
        deliveredLiters: 0,
      };
      dr.trips += 1;
      dr.deliveredLiters += t.trip.deliveredTotalLiters;
      driverMap.set(t.trip.driverId, dr);
    }

    const fuelExpenses = monthExpenses
      .filter((e) => e.expenseType === 'fuel')
      .reduce((s, e) => s + Number(e.amount), 0);
    const totalExpenses = monthExpenses.reduce((s, e) => s + Number(e.amount), 0);

    res.json({
      month: monthStr,
      totalSales,
      totalCollected,
      totalLiters,
      activeCustomersCount,
      topAreas: Array.from(areaMap.values()).sort((a, b) => b.orderCount - a.orderCount),
      topCustomers: Array.from(custMap.values())
        .sort((a, b) => b.sales - a.sales)
        .slice(0, 10),
      tankerComparison: Array.from(tankerMap.values()),
      driverComparison: Array.from(driverMap.values()),
      fuelExpenses,
      totalExpenses,
      netOperating: totalCollected - totalExpenses,
    });
  } catch (error) {
    handleErr(res, error, 'تعذر إعداد التقرير الشهري');
  }
});

apiRouter.get('/admin/audit-logs', requireRole('admin'), async (_req, res) => {
  try {
    const rows = await db
      .select({
        log: auditLogs,
        actorName: profiles.fullName,
      })
      .from(auditLogs)
      .leftJoin(profiles, eq(auditLogs.actorProfileId, profiles.id))
      .orderBy(desc(auditLogs.createdAt))
      .limit(100);

    res.json(
      rows.map((r) => ({
        ...r.log,
        actorName: r.actorName ?? 'النظام',
      }))
    );
  } catch (error) {
    handleErr(res, error, 'تعذر تحميل سجل التغييرات');
  }
});
