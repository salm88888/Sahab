import { and, desc, eq, isNull, lte, or, gte } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { areaPrices, customerPrices, factorySettings } from '../db/schema.ts';

export const UNIFIED_PRICE_SETTING_KEY = 'unified_price_per_liter';

export interface ResolvedPrice {
  pricePerLiter: number;
  priceSource: 'customer_special' | 'unified_standard' | 'area_standard';
}

export async function getUnifiedPricePerLiter(): Promise<{
  pricePerLiter: number | null;
  updatedAt: Date | null;
}> {
  const rows = await db
    .select()
    .from(factorySettings)
    .where(eq(factorySettings.settingKey, UNIFIED_PRICE_SETTING_KEY))
    .limit(1);

  if (rows.length === 0) {
    return { pricePerLiter: null, updatedAt: null };
  }
  const num = Number(rows[0].settingValue);
  if (!Number.isFinite(num) || num <= 0) {
    return { pricePerLiter: null, updatedAt: rows[0].updatedAt };
  }
  return { pricePerLiter: num, updatedAt: rows[0].updatedAt };
}

/**
 * Manual Pricing Engine (Unified Pricing Priority Rules):
 * 1. Active special customer price within [startDate, endDate] overrides standard price.
 * 2. Unified manual price per liter across ALL areas (delivery included, YER).
 * 3. Legacy per-area active price fallback if unified price has not been configured yet.
 * Never calculates prices automatically by distance.
 */
export async function resolveEffectivePrice(
  customerId: number | null,
  areaId: number | null,
  atDate: Date = new Date()
): Promise<ResolvedPrice> {
  try {
    if (customerId) {
      const special = await db
        .select()
        .from(customerPrices)
        .where(
          and(
            eq(customerPrices.customerId, customerId),
            eq(customerPrices.isActive, true),
            lte(customerPrices.startDate, atDate),
            or(isNull(customerPrices.endDate), gte(customerPrices.endDate, atDate))
          )
        )
        .orderBy(desc(customerPrices.createdAt))
        .limit(1);

      if (special.length > 0) {
        return {
          pricePerLiter: Number(special[0].pricePerLiter),
          priceSource: 'customer_special',
        };
      }
    }

    const unified = await getUnifiedPricePerLiter();
    if (unified.pricePerLiter !== null) {
      return {
        pricePerLiter: unified.pricePerLiter,
        priceSource: 'unified_standard',
      };
    }

    if (areaId && areaId > 0) {
      const areaPrice = await db
        .select()
        .from(areaPrices)
        .where(
          and(
            eq(areaPrices.areaId, areaId),
            eq(areaPrices.isActive, true),
            lte(areaPrices.effectiveFrom, atDate),
            or(isNull(areaPrices.effectiveTo), gte(areaPrices.effectiveTo, atDate))
          )
        )
        .orderBy(desc(areaPrices.effectiveFrom))
        .limit(1);

      if (areaPrice.length > 0) {
        return {
          pricePerLiter: Number(areaPrice[0].pricePerLiter),
          priceSource: 'area_standard',
        };
      }
    }

    throw new Error('NO_PRICE_CONFIGURED');
  } catch (error) {
    if (error instanceof Error && error.message === 'NO_PRICE_CONFIGURED') {
      throw new Error('لم يتم تحديد السعر الموحد للتر بعد. يرجى تحديده من لوحة المدير.');
    }
    console.error('Pricing lookup failed:', error);
    throw new Error('تعذر جلب السعر المعتمد حالياً.', { cause: error });
  }
}
