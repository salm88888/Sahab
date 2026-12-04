export const FACTORY_COORDS = {
  lat: 15.4698503,
  lng: 45.3636536,
};

export const BRAND_ASSETS = {
  logo: '/src/assets/images/logo_miyah_al_sahab_1796340651620.jpg',
  hero: '/src/assets/images/hero_water_distribution_1796340653678.jpg',
};

export const ORDER_STATUS_META: Record<
  string,
  { label: string; textClass: string; bgClass: string; step: number }
> = {
  new: { label: 'طلب جديد', textClass: 'text-sky-700', bgClass: 'bg-sky-50', step: 1 },
  under_review: { label: 'قيد المراجعة', textClass: 'text-amber-700', bgClass: 'bg-amber-50', step: 2 },
  approved: { label: 'تمت الموافقة', textClass: 'text-blue-700', bgClass: 'bg-blue-50', step: 3 },
  assigned: { label: 'تم تخصيص الوايت والسائق', textClass: 'text-indigo-700', bgClass: 'bg-indigo-50', step: 4 },
  in_transit: { label: 'السائق في الطريق', textClass: 'text-cyan-700', bgClass: 'bg-cyan-50', step: 5 },
  partially_delivered: { label: 'تم التسليم جزئياً', textClass: 'text-amber-800', bgClass: 'bg-amber-50', step: 6 },
  delivered: { label: 'تم التسليم بالكامل', textClass: 'text-emerald-700', bgClass: 'bg-emerald-50', step: 7 },
  cancelled: { label: 'ملغي', textClass: 'text-slate-600', bgClass: 'bg-slate-100', step: 0 },
  rejected: { label: 'مرفوض', textClass: 'text-rose-700', bgClass: 'bg-rose-50', step: 0 },
};

export const TRIP_STATUS_META: Record<string, { label: string; textClass: string }> = {
  draft: { label: 'بانتظار اعتماد المدير', textClass: 'text-amber-700' },
  approved: { label: 'معتمدة وجاهزة للانطلاق', textClass: 'text-sky-700' },
  in_progress: { label: 'قيد التنفيذ (في الطريق)', textClass: 'text-cyan-700' },
  completed: { label: 'مكتملة', textClass: 'text-emerald-700' },
  cancelled: { label: 'ملغاة', textClass: 'text-rose-700' },
};

export const EXPENSE_TYPE_LABELS: Record<string, string> = {
  fuel: 'وقود',
  maintenance: 'صيانة',
  wages: 'أجور',
  operational: 'مصروفات تشغيلية',
  other: 'مصروفات أخرى',
};

export const ROLE_LABELS: Record<string, string> = {
  admin: 'مدير المصنع',
  driver: 'سائق وايت',
  customer: 'زبون',
};

export function formatYER(value: number | string | null | undefined): string {
  const num = Number(value ?? 0);
  return `${num.toLocaleString('en-US', { maximumFractionDigits: 2 })} ر.ي`;
}

export function formatLiters(value: number | string | null | undefined): string {
  const num = Number(value ?? 0);
  return `${Math.round(num).toLocaleString('en-US')} لتر`;
}

export function formatDateTime(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('ar-YE', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDateOnly(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('ar-YE', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

export function formatDurationAr(totalSeconds: number | null | undefined): string {
  const sec = Math.max(0, Math.round(Number(totalSeconds ?? 0)));
  if (sec < 60) return `${sec} ث`;
  const hours = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const remSec = sec % 60;
  if (hours > 0) {
    return mins > 0 ? `${hours} س ${mins} د` : `${hours} ساعة`;
  }
  return remSec > 0 ? `${mins} د ${remSec} ث` : `${mins} دقيقة`;
}

