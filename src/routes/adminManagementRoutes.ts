import { Router, type Response } from 'express';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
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
import { type AuthRequest, requireRole } from '../middleware/auth.ts';
import {
  addPreapprovedAdminEmail,
  clearPinFailures,
  getFactoryFundamentals,
  getPreapprovedAdminEmails,
  getResetPinStatus,
  isPinRateLimited,
  isValidEmail,
  normalizeEmail,
  recordPinFailure,
  removePreapprovedAdminEmail,
  saveFactoryFundamentals,
  setResetPin,
  verifyResetPin,
} from '../services/factorySettings.ts';
import {
  getUnifiedPricePerLiter,
  UNIFIED_PRICE_SETTING_KEY,
} from '../services/pricing.ts';

export const adminManagementRouter = Router();

function handleAdminErr(res: Response, error: unknown, fallbackMessage: string) {
  console.error(fallbackMessage, error);
  const message =
    error instanceof Error && error.message ? error.message : fallbackMessage;
  res.status(400).json({ error: message });
}

const VALID_ORDER_STATUSES = new Set([
  'new',
  'under_review',
  'approved',
  'assigned',
  'in_transit',
  'partially_delivered',
  'delivered',
  'cancelled',
  'rejected',
]);

// ==================== 1. ADMIN APPROVAL BY EMAIL ====================

adminManagementRouter.get('/admin/admins', requireRole('admin'), async (_req, res) => {
  try {
    const [activeAdmins, preapprovedEmails] = await Promise.all([
      db
        .select({
          id: profiles.id,
          email: profiles.email,
          fullName: profiles.fullName,
          phone: profiles.phone,
          role: profiles.role,
          isActive: profiles.isActive,
          createdAt: profiles.createdAt,
        })
        .from(profiles)
        .where(eq(profiles.role, 'admin'))
        .orderBy(desc(profiles.createdAt)),
      getPreapprovedAdminEmails(),
    ]);

    res.json({
      admins: activeAdmins,
      preapprovedEmails,
    });
  } catch (error) {
    handleAdminErr(res, error, 'تعذر تحميل قائمة المدراء');
  }
});

adminManagementRouter.post(
  '/admin/admins/approve-email',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const email = normalizeEmail(req.body?.email);
      if (!isValidEmail(email)) {
        return res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صحيح' });
      }

      const preapprovedEmails = await addPreapprovedAdminEmail(email, req.profile!.id);

      // If a profile with this email already exists, immediately elevate it to full admin
      const existingProfiles = await db
        .select()
        .from(profiles)
        .where(sql`lower(${profiles.email}) = ${email}`);

      let promotedProfile = null;
      if (existingProfiles.length > 0) {
        for (const p of existingProfiles) {
          const [updated] = await db
            .update(profiles)
            .set({ role: 'admin', isActive: true, updatedAt: new Date() })
            .where(eq(profiles.id, p.id))
            .returning();
          promotedProfile = updated;
        }
      }

      await db.insert(auditLogs).values({
        actorProfileId: req.profile!.id,
        action: 'admin_email_approved',
        entityType: 'profile',
        entityId: promotedProfile?.id ?? null,
        newValue: {
          email,
          promotedImmediately: Boolean(promotedProfile),
        },
      });

      res.status(201).json({
        email,
        promotedImmediately: Boolean(promotedProfile),
        promotedProfile,
        preapprovedEmails,
        message: promotedProfile
          ? `تمت ترقية ${email} إلى مدير بكامل الصلاحيات فوراً`
          : `تم اعتماد البريد ${email} — سيحصل على صلاحيات المدير الكاملة تلقائياً فور تسجيل دخوله بجوجل`,
      });
    } catch (error) {
      handleAdminErr(res, error, 'تعذر اعتماد البريد الإلكتروني كمدير');
    }
  }
);

adminManagementRouter.delete(
  '/admin/admins/preapproved',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const email = normalizeEmail(req.body?.email || req.query?.email);
      if (!email) {
        return res.status(400).json({ error: 'البريد الإلكتروني مطلوب' });
      }
      if (email === 'salemjalaal1@gmail.com') {
        return res.status(400).json({ error: 'لا يمكن إزالة بريد المالك الأساسي' });
      }

      const preapprovedEmails = await removePreapprovedAdminEmail(email, req.profile!.id);
      await db.insert(auditLogs).values({
        actorProfileId: req.profile!.id,
        action: 'admin_preapproved_removed',
        entityType: 'factory_setting',
        oldValue: { email },
      });

      res.json({ preapprovedEmails });
    } catch (error) {
      handleAdminErr(res, error, 'تعذر إزالة البريد من قائمة الاعتماد');
    }
  }
);

// ==================== 2. FACTORY FUNDAMENTALS SETTINGS ====================

adminManagementRouter.get(
  '/admin/settings/fundamentals',
  requireRole('admin'),
  async (_req, res) => {
    try {
      const [fundamentals, unifiedPriceRes, resetPinStatus] = await Promise.all([
        getFactoryFundamentals(),
        getUnifiedPricePerLiter(),
        getResetPinStatus(),
      ]);

      res.json({
        fundamentals,
        unifiedPricePerLiter: unifiedPriceRes.pricePerLiter ?? 2.5,
        resetPinStatus,
      });
    } catch (error) {
      handleAdminErr(res, error, 'تعذر تحميل إعدادات المصنع الأساسية');
    }
  }
);

adminManagementRouter.put(
  '/admin/settings/fundamentals',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const {
        nameAr,
        nameEn,
        location,
        latitude,
        longitude,
        contactPhone,
        currency,
        currencyLabel,
        paymentMethod,
        defaultTankCapacityLiters,
        dieselLitersPer100Km,
        unifiedPricePerLiter,
      } = req.body ?? {};

      const oldFundamentals = await getFactoryFundamentals();
      const updatedFundamentals = await saveFactoryFundamentals(
        {
          nameAr,
          nameEn,
          location,
          latitude,
          longitude,
          contactPhone,
          currency,
          currencyLabel,
          paymentMethod,
          defaultTankCapacityLiters,
          dieselLitersPer100Km,
        },
        req.profile!.id
      );

      const unifiedPriceRes = await getUnifiedPricePerLiter();
      let latestUnifiedPrice: number | null = unifiedPriceRes.pricePerLiter;
      if (unifiedPricePerLiter !== undefined && unifiedPricePerLiter !== '') {
        const priceNum = Number(unifiedPricePerLiter);
        if (!Number.isFinite(priceNum) || priceNum <= 0 || priceNum > 1000000) {
          return res.status(400).json({ error: 'السعر الموحد للتر غير صالح' });
        }

        const priceFixed = priceNum.toFixed(2);
        await db.transaction(async (tx) => {
          await tx
            .insert(factorySettings)
            .values({
              settingKey: UNIFIED_PRICE_SETTING_KEY,
              settingValue: priceFixed,
              updatedBy: req.profile!.id,
              updatedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: factorySettings.settingKey,
              set: {
                settingValue: priceFixed,
                updatedBy: req.profile!.id,
                updatedAt: new Date(),
              },
            });

          // Sync all active area prices so quotes stay consistent everywhere
          const allAreas = await tx.select({ id: areas.id }).from(areas);
          await tx
            .update(areaPrices)
            .set({ isActive: false, effectiveTo: new Date() })
            .where(eq(areaPrices.isActive, true));

          if (allAreas.length > 0) {
            await tx.insert(areaPrices).values(
              allAreas.map((a) => ({
                areaId: a.id,
                pricePerLiter: priceFixed,
                isActive: true,
                createdBy: req.profile!.id,
              }))
            );
          }
        });
        latestUnifiedPrice = priceNum;
      }

      await db.insert(auditLogs).values({
        actorProfileId: req.profile!.id,
        action: 'factory_fundamentals_updated',
        entityType: 'factory_setting',
        oldValue: oldFundamentals,
        newValue: { ...updatedFundamentals, unifiedPricePerLiter: latestUnifiedPrice },
      });

      res.json({
        fundamentals: updatedFundamentals,
        unifiedPricePerLiter: latestUnifiedPrice,
      });
    } catch (error) {
      handleAdminErr(res, error, 'تعذر حفظ إعدادات المصنع الأساسية');
    }
  }
);

// ==================== 3. SECURITY PIN & FULL DATABASE RESET ====================

adminManagementRouter.get(
  '/admin/settings/reset-pin/status',
  requireRole('admin'),
  async (_req, res) => {
    try {
      const status = await getResetPinStatus();
      res.json(status);
    } catch (error) {
      handleAdminErr(res, error, 'تعذر التحقق من حالة رمز الأمان');
    }
  }
);

adminManagementRouter.post(
  '/admin/settings/reset-pin/setup',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const status = await getResetPinStatus();
      if (status.configured) {
        return res
          .status(409)
          .json({ error: 'رمز الأمان مضبوط بالفعل. استخدم خيار تغيير رمز الأمان.' });
      }
      const pin = typeof req.body?.pin === 'string' ? req.body.pin : '';
      await setResetPin(pin, req.profile!.id);

      await db.insert(auditLogs).values({
        actorProfileId: req.profile!.id,
        action: 'admin_reset_pin_configured',
        entityType: 'factory_setting',
      });

      res.status(201).json({ configured: true, source: 'db' });
    } catch (error) {
      handleAdminErr(res, error, 'تعذر إعداد رمز الأمان');
    }
  }
);

adminManagementRouter.put(
  '/admin/settings/reset-pin',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const actorKey = `pin:${req.profile!.id}`;
      if (isPinRateLimited(actorKey)) {
        return res
          .status(429)
          .json({ error: 'محاولات خاطئة كثيرة، يرجى الانتظار 15 دقيقة قبل المحاولة مجدداً' });
      }

      const currentPin = typeof req.body?.currentPin === 'string' ? req.body.currentPin : '';
      const newPin = typeof req.body?.newPin === 'string' ? req.body.newPin : '';

      const status = await getResetPinStatus();
      if (!status.configured) {
        return res.status(400).json({ error: 'لم يتم إعداد رمز أمان بعد' });
      }
      if (status.source === 'env') {
        return res
          .status(400)
          .json({ error: 'رمز الأمان مُدار حالياً عبر إعدادات الخادم ولا يمكن تغييره من الواجهة' });
      }

      const verified = await verifyResetPin(currentPin);
      if (!verified.ok) {
        recordPinFailure(actorKey);
        return res.status(401).json({ error: 'رمز الأمان الحالي غير صحيح' });
      }

      clearPinFailures(actorKey);
      await setResetPin(newPin, req.profile!.id);

      await db.insert(auditLogs).values({
        actorProfileId: req.profile!.id,
        action: 'admin_reset_pin_changed',
        entityType: 'factory_setting',
      });

      res.json({ ok: true, configured: true, source: 'db' });
    } catch (error) {
      handleAdminErr(res, error, 'تعذر تغيير رمز الأمان');
    }
  }
);

adminManagementRouter.post(
  '/admin/database/reset',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const actorKey = `pin:${req.profile!.id}`;
      if (isPinRateLimited(actorKey)) {
        return res
          .status(429)
          .json({ error: 'محاولات خاطئة كثيرة، يرجى الانتظار 15 دقيقة قبل المحاولة مجدداً' });
      }

      const pin = typeof req.body?.pin === 'string' ? req.body.pin : '';
      const confirmText = typeof req.body?.confirmText === 'string' ? req.body.confirmText.trim() : '';
      const includeDrivers = Boolean(req.body?.includeDrivers);
      const includeTankers = Boolean(req.body?.includeTankers);
      const includeAreas = Boolean(req.body?.includeAreas);

      if (confirmText !== 'تصفير') {
        return res
          .status(400)
          .json({ error: 'يرجى كتابة كلمة «تصفير» للتأكيد قبل تنفيذ العملية' });
      }

      const pinResult = await verifyResetPin(pin);
      if (!pinResult.configured) {
        return res
          .status(400)
          .json({ error: 'يجب إعداد رمز الأمان أولاً قبل تنفيذ تصفير قاعدة البيانات' });
      }
      if (!pinResult.ok) {
        recordPinFailure(actorKey);
        return res.status(401).json({ error: 'رمز الأمان غير صحيح' });
      }
      clearPinFailures(actorKey);

      const summary = await db.transaction(async (tx) => {
        // Strict FK-safe deletion order
        await tx.delete(gpsLogs);
        await tx.delete(payments);
        await tx.delete(deliveries);
        await tx.delete(tripOrders);
        await tx.delete(expenses);
        await tx.delete(trips);
        await tx.delete(orders);
        await tx.delete(customerPrices);
        await tx.delete(customers);
        await tx.delete(notifications);
        await tx.delete(auditLogs);

        if (includeTankers) {
          await tx.delete(tankers);
        } else {
          await tx.update(tankers).set({ status: 'available', updatedAt: new Date() });
        }

        if (includeDrivers) {
          if (!includeTankers) {
            await tx.update(tankers).set({ defaultDriverId: null, updatedAt: new Date() });
          }
          const driverProfiles = await tx
            .select({ id: profiles.id })
            .from(profiles)
            .where(eq(profiles.role, 'driver'));
          const driverProfileIds = driverProfiles.map((p) => p.id);

          await tx.delete(drivers);
          await tx.delete(driverCredentials);

          if (driverProfileIds.length > 0) {
            await tx
              .update(factorySettings)
              .set({ updatedBy: null })
              .where(inArray(factorySettings.updatedBy, driverProfileIds));
            await tx
              .update(areaPrices)
              .set({ createdBy: null })
              .where(inArray(areaPrices.createdBy, driverProfileIds));
            await tx
              .delete(profiles)
              .where(
                and(inArray(profiles.id, driverProfileIds), ne(profiles.role, 'admin'))
              );
          }
        }

        if (includeAreas) {
          await tx.delete(areaPrices);
          await tx.delete(areas);
        }

        await tx.insert(auditLogs).values({
          actorProfileId: req.profile!.id,
          action: 'database_full_reset',
          entityType: 'database',
          newValue: {
            includeDrivers,
            includeTankers,
            includeAreas,
            executedAt: new Date().toISOString(),
          },
        });

        return {
          ok: true,
          includeDrivers,
          includeTankers,
          includeAreas,
        };
      });

      res.json({
        ...summary,
        message: 'تم تصفير البيانات بنجاح مع الإبقاء على حسابات المدراء وإعدادات المصنع',
      });
    } catch (error) {
      handleAdminErr(res, error, 'تعذر تنفيذ تصفير قاعدة البيانات');
    }
  }
);

// ==================== 4. DELETE CUSTOMER ====================

adminManagementRouter.delete(
  '/admin/customers/:id',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const customerId = Number(req.params.id);
      if (!Number.isInteger(customerId) || customerId <= 0) {
        return res.status(400).json({ error: 'معرّف العميل غير صالح' });
      }

      const deleted = await db.transaction(async (tx) => {
        const existing = await tx
          .select()
          .from(customers)
          .where(eq(customers.id, customerId))
          .limit(1);
        if (existing.length === 0) {
          throw new Error('العميل غير موجود');
        }
        const cust = existing[0];

        const custOrders = await tx
          .select({ id: orders.id })
          .from(orders)
          .where(eq(orders.customerId, customerId));
        const orderIds = custOrders.map((o) => o.id);

        if (orderIds.length > 0) {
          const linkedTripOrderRows = await tx
            .select({ tripId: tripOrders.tripId })
            .from(tripOrders)
            .where(inArray(tripOrders.orderId, orderIds));
          const affectedTripIds = Array.from(new Set(linkedTripOrderRows.map((r) => r.tripId)));

          await tx.delete(payments).where(inArray(payments.orderId, orderIds));
          await tx.delete(deliveries).where(inArray(deliveries.orderId, orderIds));
          await tx.delete(tripOrders).where(inArray(tripOrders.orderId, orderIds));
          await tx.delete(orders).where(inArray(orders.id, orderIds));

          for (const tripId of affectedTripIds) {
            const [assignedAgg, deliveredAgg] = await Promise.all([
              tx
                .select({ total: sql<number>`coalesce(sum(${tripOrders.allocatedLiters}), 0)::int` })
                .from(tripOrders)
                .where(eq(tripOrders.tripId, tripId)),
              tx
                .select({ total: sql<number>`coalesce(sum(${deliveries.deliveredLiters}), 0)::int` })
                .from(deliveries)
                .where(eq(deliveries.tripId, tripId)),
            ]);
            await tx
              .update(trips)
              .set({
                assignedTotalLiters: Number(assignedAgg[0]?.total ?? 0),
                deliveredTotalLiters: Number(deliveredAgg[0]?.total ?? 0),
                updatedAt: new Date(),
              })
              .where(eq(trips.id, tripId));
          }
        }

        await tx.delete(customerPrices).where(eq(customerPrices.customerId, customerId));
        await tx.delete(customers).where(eq(customers.id, customerId));

        await tx.insert(auditLogs).values({
          actorProfileId: req.profile!.id,
          action: 'customer_deleted',
          entityType: 'customer',
          entityId: customerId,
          oldValue: {
            fullName: cust.fullName,
            phone: cust.phone,
            deletedOrdersCount: orderIds.length,
          },
        });

        return { id: customerId, fullName: cust.fullName, deletedOrdersCount: orderIds.length };
      });

      res.json(deleted);
    } catch (error) {
      handleAdminErr(res, error, 'تعذر حذف العميل');
    }
  }
);

// ==================== 5. FULL EDIT & DELETE ORDER ====================

adminManagementRouter.put(
  '/admin/orders/:id',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const orderId = Number(req.params.id);
      if (!Number.isInteger(orderId) || orderId <= 0) {
        return res.status(400).json({ error: 'معرّف الطلب غير صالح' });
      }

      const {
        areaId,
        requestedLiters,
        pricePerLiter,
        paidAmount,
        deliveryAddress,
        customerNotes,
        status,
      } = req.body ?? {};

      const updated = await db.transaction(async (tx) => {
        const existingRows = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, orderId))
          .limit(1);
        if (existingRows.length === 0) {
          throw new Error('الطلب غير موجود');
        }
        const cur = existingRows[0];

        let nextAreaId = cur.areaId;
        if (areaId !== undefined && areaId !== null && areaId !== '') {
          const parsedAreaId = Number(areaId);
          if (!Number.isInteger(parsedAreaId) || parsedAreaId <= 0) {
            throw new Error('المنطقة المختارة غير صالحة');
          }
          const areaCheck = await tx
            .select({ id: areas.id })
            .from(areas)
            .where(eq(areas.id, parsedAreaId))
            .limit(1);
          if (areaCheck.length === 0) {
            throw new Error('المنطقة المختارة غير موجودة');
          }
          nextAreaId = parsedAreaId;
        }

        const nextRequestedLiters =
          requestedLiters !== undefined && requestedLiters !== ''
            ? Math.round(Number(requestedLiters))
            : cur.requestedLiters;
        if (!Number.isFinite(nextRequestedLiters) || nextRequestedLiters < 100 || nextRequestedLiters > 200000) {
          throw new Error('الكمية المطلوبة يجب أن تكون بين 100 و 200,000 لتر');
        }

        const nextPrice =
          pricePerLiter !== undefined && pricePerLiter !== ''
            ? Number(pricePerLiter)
            : Number(cur.pricePerLiter);
        if (!Number.isFinite(nextPrice) || nextPrice <= 0 || nextPrice > 1000000) {
          throw new Error('سعر اللتر غير صالح');
        }

        const nextPaid =
          paidAmount !== undefined && paidAmount !== ''
            ? Number(paidAmount)
            : Number(cur.paidAmount);
        if (!Number.isFinite(nextPaid) || nextPaid < 0) {
          throw new Error('المبلغ المدفوع غير صالح');
        }

        let nextStatus = cur.status;
        if (status !== undefined && status !== '') {
          if (!VALID_ORDER_STATUSES.has(String(status))) {
            throw new Error('حالة الطلب غير صالحة');
          }
          nextStatus = String(status);
        }

        const nextAddress =
          deliveryAddress !== undefined
            ? String(deliveryAddress).trim() || cur.deliveryAddress
            : cur.deliveryAddress;

        const nextNotes =
          customerNotes !== undefined
            ? String(customerNotes).trim() || null
            : cur.customerNotes;

        const nextTotal = Number((nextRequestedLiters * nextPrice).toFixed(2));
        const nextRemaining = Math.max(0, nextRequestedLiters - cur.deliveredLiters);

        const [saved] = await tx
          .update(orders)
          .set({
            areaId: nextAreaId,
            requestedLiters: nextRequestedLiters,
            remainingLiters: nextRemaining,
            pricePerLiter: nextPrice.toFixed(2),
            totalAmount: nextTotal.toFixed(2),
            paidAmount: nextPaid.toFixed(2),
            deliveryAddress: nextAddress,
            customerNotes: nextNotes,
            status: nextStatus,
            updatedAt: new Date(),
          })
          .where(eq(orders.id, orderId))
          .returning();

        await tx.insert(auditLogs).values({
          actorProfileId: req.profile!.id,
          action: 'order_admin_edited',
          entityType: 'order',
          entityId: orderId,
          oldValue: {
            areaId: cur.areaId,
            requestedLiters: cur.requestedLiters,
            pricePerLiter: cur.pricePerLiter,
            totalAmount: cur.totalAmount,
            paidAmount: cur.paidAmount,
            status: cur.status,
          },
          newValue: {
            areaId: saved.areaId,
            requestedLiters: saved.requestedLiters,
            pricePerLiter: saved.pricePerLiter,
            totalAmount: saved.totalAmount,
            paidAmount: saved.paidAmount,
            status: saved.status,
          },
        });

        return saved;
      });

      res.json(updated);
    } catch (error) {
      handleAdminErr(res, error, 'تعذر تعديل الطلب');
    }
  }
);

adminManagementRouter.delete(
  '/admin/orders/:id',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const orderId = Number(req.params.id);
      if (!Number.isInteger(orderId) || orderId <= 0) {
        return res.status(400).json({ error: 'معرّف الطلب غير صالح' });
      }

      const result = await db.transaction(async (tx) => {
        const existingRows = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, orderId))
          .limit(1);
        if (existingRows.length === 0) {
          throw new Error('الطلب غير موجود');
        }
        const ord = existingRows[0];

        const linkedTripOrderRows = await tx
          .select({ tripId: tripOrders.tripId })
          .from(tripOrders)
          .where(eq(tripOrders.orderId, orderId));
        const affectedTripIds = Array.from(new Set(linkedTripOrderRows.map((r) => r.tripId)));

        await tx.delete(payments).where(eq(payments.orderId, orderId));
        await tx.delete(deliveries).where(eq(deliveries.orderId, orderId));
        await tx.delete(tripOrders).where(eq(tripOrders.orderId, orderId));
        await tx.delete(orders).where(eq(orders.id, orderId));

        for (const tripId of affectedTripIds) {
          const [assignedAgg, deliveredAgg] = await Promise.all([
            tx
              .select({ total: sql<number>`coalesce(sum(${tripOrders.allocatedLiters}), 0)::int` })
              .from(tripOrders)
              .where(eq(tripOrders.tripId, tripId)),
            tx
              .select({ total: sql<number>`coalesce(sum(${deliveries.deliveredLiters}), 0)::int` })
              .from(deliveries)
              .where(eq(deliveries.tripId, tripId)),
          ]);
          await tx
            .update(trips)
            .set({
              assignedTotalLiters: Number(assignedAgg[0]?.total ?? 0),
              deliveredTotalLiters: Number(deliveredAgg[0]?.total ?? 0),
              updatedAt: new Date(),
            })
            .where(eq(trips.id, tripId));
        }

        await tx.insert(auditLogs).values({
          actorProfileId: req.profile!.id,
          action: 'order_deleted',
          entityType: 'order',
          entityId: orderId,
          oldValue: {
            orderNumber: ord.orderNumber,
            requestedLiters: ord.requestedLiters,
            totalAmount: ord.totalAmount,
          },
        });

        return { id: orderId, orderNumber: ord.orderNumber };
      });

      res.json(result);
    } catch (error) {
      handleAdminErr(res, error, 'تعذر حذف الطلب');
    }
  }
);

// ==================== 6. DELETE DRIVER ====================

adminManagementRouter.delete(
  '/admin/drivers/:id',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const driverId = Number(req.params.id);
      if (!Number.isInteger(driverId) || driverId <= 0) {
        return res.status(400).json({ error: 'معرّف السائق غير صالح' });
      }

      const deleted = await db.transaction(async (tx) => {
        const existingRows = await tx
          .select()
          .from(drivers)
          .where(eq(drivers.id, driverId))
          .limit(1);
        if (existingRows.length === 0) {
          throw new Error('السائق غير موجود');
        }
        const drv = existingRows[0];

        const drvTrips = await tx
          .select({ id: trips.id, tankerId: trips.tankerId })
          .from(trips)
          .where(eq(trips.driverId, driverId));
        const tripIds = drvTrips.map((t) => t.id);
        const affectedTankerIds = Array.from(new Set(drvTrips.map((t) => t.tankerId)));

        const affectedOrderIdSet = new Set<number>();
        if (tripIds.length > 0) {
          const toRows = await tx
            .select({ orderId: tripOrders.orderId })
            .from(tripOrders)
            .where(inArray(tripOrders.tripId, tripIds));
          for (const r of toRows) affectedOrderIdSet.add(r.orderId);
        }
        const drvDeliveries = await tx
          .select({ id: deliveries.id, orderId: deliveries.orderId })
          .from(deliveries)
          .where(
            tripIds.length > 0
              ? sql`${deliveries.driverId} = ${driverId} OR ${deliveries.tripId} IN (${sql.join(
                  tripIds.map((id) => sql`${id}`),
                  sql`, `
                )})`
              : eq(deliveries.driverId, driverId)
          );
        const deliveryIds = drvDeliveries.map((d) => d.id);
        for (const d of drvDeliveries) affectedOrderIdSet.add(d.orderId);

        // 1. Delete GPS logs
        await tx.delete(gpsLogs).where(eq(gpsLogs.driverId, driverId));
        if (tripIds.length > 0) {
          await tx.delete(gpsLogs).where(inArray(gpsLogs.tripId, tripIds));
        }

        // 2. Detach payments & expenses from driver/trips/deliveries
        await tx
          .update(payments)
          .set({ driverId: null })
          .where(eq(payments.driverId, driverId));
        if (tripIds.length > 0) {
          await tx
            .update(payments)
            .set({ tripId: null })
            .where(inArray(payments.tripId, tripIds));
          await tx
            .update(expenses)
            .set({ tripId: null })
            .where(inArray(expenses.tripId, tripIds));
        }
        if (deliveryIds.length > 0) {
          await tx
            .update(payments)
            .set({ deliveryId: null })
            .where(inArray(payments.deliveryId, deliveryIds));
          await tx.delete(deliveries).where(inArray(deliveries.id, deliveryIds));
        }

        // 3. Delete trip orders & trips
        if (tripIds.length > 0) {
          await tx.delete(tripOrders).where(inArray(tripOrders.tripId, tripIds));
          await tx.delete(trips).where(inArray(trips.id, tripIds));
        }

        // 4. Unlink tankers & free tankers if no active trip remains
        await tx
          .update(tankers)
          .set({ defaultDriverId: null, updatedAt: new Date() })
          .where(eq(tankers.defaultDriverId, driverId));

        for (const tankerId of affectedTankerIds) {
          const activeTrips = await tx
            .select({ id: trips.id })
            .from(trips)
            .where(and(eq(trips.tankerId, tankerId), eq(trips.status, 'in_progress')))
            .limit(1);
          if (activeTrips.length === 0) {
            await tx
              .update(tankers)
              .set({ status: 'available', updatedAt: new Date() })
              .where(and(eq(tankers.id, tankerId), eq(tankers.status, 'on_trip')));
          }
        }

        // 5. Recompute affected orders after trip/delivery removal
        for (const orderId of affectedOrderIdSet) {
          const ordRows = await tx
            .select()
            .from(orders)
            .where(eq(orders.id, orderId))
            .limit(1);
          if (ordRows.length === 0) continue;
          const ord = ordRows[0];
          const delAgg = await tx
            .select({ total: sql<number>`coalesce(sum(${deliveries.deliveredLiters}), 0)::int` })
            .from(deliveries)
            .where(eq(deliveries.orderId, orderId));
          const deliveredLiters = Number(delAgg[0]?.total ?? 0);
          const remainingLiters = Math.max(0, ord.requestedLiters - deliveredLiters);
          let nextStatus = ord.status;
          if (deliveredLiters >= ord.requestedLiters) {
            nextStatus = 'delivered';
          } else if (deliveredLiters > 0) {
            nextStatus = 'partially_delivered';
          } else if (['assigned', 'in_transit', 'delivered', 'partially_delivered'].includes(ord.status)) {
            nextStatus = 'approved';
          }
          await tx
            .update(orders)
            .set({ deliveredLiters, remainingLiters, status: nextStatus, updatedAt: new Date() })
            .where(eq(orders.id, orderId));
        }

        // 6. Delete driver row
        await tx.delete(drivers).where(eq(drivers.id, driverId));

        // 7. Revoke driver credentials and clean up driver-only profile
        if (drv.profileId) {
          await tx
            .delete(driverCredentials)
            .where(eq(driverCredentials.profileId, drv.profileId));

          const profRows = await tx
            .select()
            .from(profiles)
            .where(eq(profiles.id, drv.profileId))
            .limit(1);

          if (profRows[0] && profRows[0].role !== 'admin') {
            const expCheck = await tx
              .select({ id: expenses.id })
              .from(expenses)
              .where(eq(expenses.recordedBy, drv.profileId))
              .limit(1);

            if (expCheck.length === 0) {
              await tx.update(orders).set({ createdBy: null }).where(eq(orders.createdBy, drv.profileId));
              await tx.update(orders).set({ approvedBy: null }).where(eq(orders.approvedBy, drv.profileId));
              await tx.update(trips).set({ createdBy: null }).where(eq(trips.createdBy, drv.profileId));
              await tx.update(trips).set({ approvedBy: null }).where(eq(trips.approvedBy, drv.profileId));
              await tx.update(payments).set({ recordedBy: null }).where(eq(payments.recordedBy, drv.profileId));
              await tx.update(auditLogs).set({ actorProfileId: null }).where(eq(auditLogs.actorProfileId, drv.profileId));
              await tx.update(factorySettings).set({ updatedBy: null }).where(eq(factorySettings.updatedBy, drv.profileId));
              await tx.update(areaPrices).set({ createdBy: null }).where(eq(areaPrices.createdBy, drv.profileId));
              await tx.update(customerPrices).set({ createdBy: null }).where(eq(customerPrices.createdBy, drv.profileId));
              await tx.update(driverCredentials).set({ createdBy: null }).where(eq(driverCredentials.createdBy, drv.profileId));

              if (profRows[0].uid.startsWith('driver_')) {
                await tx.delete(profiles).where(eq(profiles.id, drv.profileId));
              } else {
                await tx
                  .update(profiles)
                  .set({ role: 'customer', updatedAt: new Date() })
                  .where(eq(profiles.id, drv.profileId));
              }
            } else {
              await tx
                .update(profiles)
                .set({ role: 'customer', isActive: false, updatedAt: new Date() })
                .where(eq(profiles.id, drv.profileId));
            }
          }
        }

        await tx.insert(auditLogs).values({
          actorProfileId: req.profile!.id,
          action: 'driver_deleted',
          entityType: 'driver',
          entityId: driverId,
          oldValue: {
            fullName: drv.fullName,
            phone: drv.phone,
            deletedTripsCount: tripIds.length,
          },
        });

        return { id: driverId, fullName: drv.fullName, deletedTripsCount: tripIds.length };
      });

      res.json(deleted);
    } catch (error) {
      handleAdminErr(res, error, 'تعذر حذف السائق');
    }
  }
);

// ==================== 7. DELETE TRIPS (SINGLE & BULK) ====================

async function deleteTripsInternal(tripIds: number[], actorProfileId: number) {
  return db.transaction(async (tx) => {
    const existingTrips = await tx
      .select()
      .from(trips)
      .where(inArray(trips.id, tripIds));

    if (existingTrips.length === 0) {
      throw new Error('لم يتم العثور على الرحلات المطلوبة');
    }

    const foundIds = existingTrips.map((t) => t.id);
    const affectedTankerIds = Array.from(new Set(existingTrips.map((t) => t.tankerId)));

    const toRows = await tx
      .select({ orderId: tripOrders.orderId })
      .from(tripOrders)
      .where(inArray(tripOrders.tripId, foundIds));

    const delRows = await tx
      .select({ id: deliveries.id, orderId: deliveries.orderId })
      .from(deliveries)
      .where(inArray(deliveries.tripId, foundIds));

    const deliveryIds = delRows.map((d) => d.id);
    const affectedOrderIds = Array.from(
      new Set([...toRows.map((r) => r.orderId), ...delRows.map((d) => d.orderId)])
    );

    await tx.delete(gpsLogs).where(inArray(gpsLogs.tripId, foundIds));
    await tx.update(payments).set({ tripId: null }).where(inArray(payments.tripId, foundIds));
    await tx.update(expenses).set({ tripId: null }).where(inArray(expenses.tripId, foundIds));

    if (deliveryIds.length > 0) {
      await tx
        .update(payments)
        .set({ deliveryId: null })
        .where(inArray(payments.deliveryId, deliveryIds));
      await tx.delete(deliveries).where(inArray(deliveries.id, deliveryIds));
    }

    await tx.delete(tripOrders).where(inArray(tripOrders.tripId, foundIds));
    await tx.delete(trips).where(inArray(trips.id, foundIds));

    // Free tankers if they no longer have an in_progress trip
    for (const tankerId of affectedTankerIds) {
      const activeTrips = await tx
        .select({ id: trips.id })
        .from(trips)
        .where(and(eq(trips.tankerId, tankerId), eq(trips.status, 'in_progress')))
        .limit(1);
      if (activeTrips.length === 0) {
        await tx
          .update(tankers)
          .set({ status: 'available', updatedAt: new Date() })
          .where(and(eq(tankers.id, tankerId), eq(tankers.status, 'on_trip')));
      }
    }

    // Recompute affected orders
    for (const orderId of affectedOrderIds) {
      const ordRows = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, orderId))
        .limit(1);
      if (ordRows.length === 0) continue;
      const ord = ordRows[0];
      const delAgg = await tx
        .select({ total: sql<number>`coalesce(sum(${deliveries.deliveredLiters}), 0)::int` })
        .from(deliveries)
        .where(eq(deliveries.orderId, orderId));
      const deliveredLiters = Number(delAgg[0]?.total ?? 0);
      const remainingLiters = Math.max(0, ord.requestedLiters - deliveredLiters);

      let nextStatus = ord.status;
      if (deliveredLiters >= ord.requestedLiters) {
        nextStatus = 'delivered';
      } else if (deliveredLiters > 0) {
        nextStatus = 'partially_delivered';
      } else if (['assigned', 'in_transit', 'delivered', 'partially_delivered'].includes(ord.status)) {
        nextStatus = 'approved';
      }

      await tx
        .update(orders)
        .set({ deliveredLiters, remainingLiters, status: nextStatus, updatedAt: new Date() })
        .where(eq(orders.id, orderId));
    }

    await tx.insert(auditLogs).values({
      actorProfileId,
      action: foundIds.length === 1 ? 'trip_deleted' : 'trips_bulk_deleted',
      entityType: 'trip',
      entityId: foundIds.length === 1 ? foundIds[0] : null,
      oldValue: {
        count: foundIds.length,
        tripNumbers: existingTrips.map((t) => t.tripNumber),
      },
    });

    return {
      deletedCount: foundIds.length,
      deletedIds: foundIds,
    };
  });
}

adminManagementRouter.delete(
  '/admin/trips/:id',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const tripId = Number(req.params.id);
      if (!Number.isInteger(tripId) || tripId <= 0) {
        return res.status(400).json({ error: 'معرّف الرحلة غير صالح' });
      }
      const result = await deleteTripsInternal([tripId], req.profile!.id);
      res.json(result);
    } catch (error) {
      handleAdminErr(res, error, 'تعذر حذف الرحلة');
    }
  }
);

adminManagementRouter.post(
  '/admin/trips/delete-bulk',
  requireRole('admin'),
  async (req: AuthRequest, res) => {
    try {
      const mode = typeof req.body?.mode === 'string' ? req.body.mode : 'ids';
      let targetIds: number[] = [];

      if (mode === 'completed') {
        const rows = await db
          .select({ id: trips.id })
          .from(trips)
          .where(inArray(trips.status, ['completed', 'cancelled']));
        targetIds = rows.map((r) => r.id);
      } else if (mode === 'all') {
        const rows = await db.select({ id: trips.id }).from(trips);
        targetIds = rows.map((r) => r.id);
      } else if (Array.isArray(req.body?.tripIds)) {
        targetIds = req.body.tripIds
          .map((v: unknown) => Number(v))
          .filter((v: number) => Number.isInteger(v) && v > 0);
      }

      if (targetIds.length === 0) {
        return res.status(400).json({ error: 'لا توجد رحلات محددة للحذف' });
      }

      const result = await deleteTripsInternal(targetIds, req.profile!.id);
      res.json(result);
    } catch (error) {
      handleAdminErr(res, error, 'تعذر حذف الرحلات');
    }
  }
);
