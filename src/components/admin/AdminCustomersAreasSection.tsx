import React, { useCallback, useEffect, useState } from 'react';
import { MapPin, Plus, Search, Tag, Trash2, Edit2, Map as MapIcon } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import {
  FACTORY_COORDS,
  formatDateOnly,
  formatLiters,
  formatYER,
} from '../../lib/constants.ts';
import { MapPinItem, MiyahMap, MiyahMapLegend } from '../maps/MiyahMap.tsx';
import { AreaCombobox } from '../shared/AreaCombobox.tsx';

interface AreaItem {
  id: number;
  name: string;
  description: string | null;
  isActive: boolean;
  currentPricePerLiter: number | null;
  isUnifiedPrice?: boolean;
  priceEffectiveFrom: string | null;
}

interface CustomerItem {
  id: number;
  fullName: string;
  phone: string;
  areaId: number | null;
  areaName: string;
  detailedAddress: string | null;
  latitude: number | null;
  longitude: number | null;
  tankCapacityLiters: number;
  orderCount: number;
  totalLiters: number;
  totalAmount: number;
  paidAmount: number;
  lastOrderAt: string | null;
  activeSpecialPrice: {
    id: number;
    pricePerLiter: number;
    startDate: string;
    endDate: string | null;
    notes: string | null;
  } | null;
}

export const AdminCustomersAreasSection: React.FC<{ initialTab?: 'customers' | 'areas' }> = ({
  initialTab = 'customers',
}) => {
  const [subTab, setSubTab] = useState<'customers' | 'areas'>(initialTab);
  const [areas, setAreas] = useState<AreaItem[]>([]);
  const [customers, setCustomers] = useState<CustomerItem[]>([]);
  const [search, setSearch] = useState('');
  const [filterAreaId, setFilterAreaId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [showCustomersMap, setShowCustomersMap] = useState(true);

  // Unified Price for all areas
  const [unifiedPrice, setUnifiedPrice] = useState<number | null>(null);
  const [unifiedUpdatedAt, setUnifiedUpdatedAt] = useState<string | null>(null);
  const [unifiedInput, setUnifiedInput] = useState('');
  const [savingUnified, setSavingUnified] = useState(false);

  // Area Modal
  const [areaModal, setAreaModal] = useState<{ open: boolean; editing: AreaItem | null }>({
    open: false,
    editing: null,
  });
  const [areaForm, setAreaForm] = useState({
    name: '',
    description: '',
    pricePerLiter: '',
    isActive: true,
  });

  // Customer Modal
  const [custModal, setCustModal] = useState<{ open: boolean; editing: CustomerItem | null }>({
    open: false,
    editing: null,
  });
  const [custForm, setCustForm] = useState({
    fullName: '',
    phone: '',
    areaId: '',
    areaName: '',
    newAreaPricePerLiter: '',
    detailedAddress: '',
    tankCapacityLiters: '3000',
    latitude: FACTORY_COORDS.lat,
    longitude: FACTORY_COORDS.lng,
    hasCoords: false,
  });

  // Special Price Modal
  const [specialModal, setSpecialModal] = useState<CustomerItem | null>(null);
  const [specialForm, setSpecialForm] = useState({
    pricePerLiter: '',
    startDate: new Date().toISOString().slice(0, 10),
    endDate: '',
    notes: '',
  });

  // Delete Customer Confirmation Modal
  const [deleteCustModal, setDeleteCustModal] = useState<CustomerItem | null>(null);

  const handleDeleteCustomer = async () => {
    if (!deleteCustModal) return;
    setSubmitting(true);
    setError(null);
    setInfoMsg(null);
    try {
      await apiRequest(`/admin/customers/${deleteCustModal.id}`, {
        method: 'DELETE',
      });
      setInfoMsg(`تم حذف العميل «${deleteCustModal.fullName}» بنجاح`);
      setDeleteCustModal(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف العميل');
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    setSubTab(initialTab);
  }, [initialTab]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('q', search.trim());
      if (filterAreaId) qs.set('areaId', filterAreaId);
      const [areaList, custList, unifiedRes] = await Promise.all([
        apiRequest<AreaItem[]>('/areas'),
        apiRequest<CustomerItem[]>(`/admin/customers?${qs.toString()}`),
        apiRequest<{ unifiedPricePerLiter: number | null; updatedAt: string | null }>(
          '/pricing/unified'
        ),
      ]);
      setAreas(areaList);
      setCustomers(custList);
      setUnifiedPrice(unifiedRes.unifiedPricePerLiter);
      setUnifiedUpdatedAt(unifiedRes.updatedAt);
      if (unifiedRes.unifiedPricePerLiter !== null) {
        setUnifiedInput(String(unifiedRes.unifiedPricePerLiter));
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل البيانات');
    } finally {
      setLoading(false);
    }
  }, [search, filterAreaId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSaveUnifiedPrice = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(unifiedInput);
    if (!Number.isFinite(num) || num <= 0) {
      setError('يرجى إدخال سعر موحد صحيح للتر بالريال اليمني');
      return;
    }
    setSavingUnified(true);
    setError(null);
    setInfoMsg(null);
    try {
      const res = await apiRequest<{ unifiedPricePerLiter: number; updatedAt: string }>(
        '/admin/pricing/unified',
        {
          method: 'PUT',
          body: { pricePerLiter: num },
        }
      );
      setUnifiedPrice(res.unifiedPricePerLiter);
      setUnifiedUpdatedAt(res.updatedAt);
      setInfoMsg(
        `تم اعتماد السعر الموحد (${formatYER(res.unifiedPricePerLiter)} / لتر) لجميع المناطق بنجاح.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ السعر الموحد');
    } finally {
      setSavingUnified(false);
    }
  };

  const handleSaveArea = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setInfoMsg(null);
    try {
      if (areaModal.editing) {
        await apiRequest(`/admin/areas/${areaModal.editing.id}`, {
          method: 'PUT',
          body: {
            name: areaForm.name,
            description: areaForm.description,
            isActive: areaForm.isActive,
            pricePerLiter:
              unifiedPrice === null && areaForm.pricePerLiter
                ? Number(areaForm.pricePerLiter)
                : undefined,
          },
        });
      } else {
        await apiRequest('/admin/areas', {
          method: 'POST',
          body: {
            name: areaForm.name,
            description: areaForm.description,
            pricePerLiter:
              unifiedPrice === null && areaForm.pricePerLiter
                ? Number(areaForm.pricePerLiter)
                : undefined,
          },
        });
      }
      setAreaModal({ open: false, editing: null });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ المنطقة');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteArea = async (area: AreaItem) => {
    setError(null);
    setInfoMsg(null);
    try {
      const res = await apiRequest<{ action: string; message: string }>(
        `/admin/areas/${area.id}`,
        { method: 'DELETE' }
      );
      setInfoMsg(res.message);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تنفيذ الإجراء');
    }
  };

  const handleSaveCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const payload = {
        fullName: custForm.fullName,
        phone: custForm.phone,
        areaId: custForm.areaId ? Number(custForm.areaId) : undefined,
        areaName: custForm.areaName.trim() || undefined,
        newAreaPricePerLiter:
          !custForm.areaId && custForm.newAreaPricePerLiter
            ? Number(custForm.newAreaPricePerLiter)
            : undefined,
        detailedAddress: custForm.detailedAddress,
        tankCapacityLiters: Number(custForm.tankCapacityLiters) || 3000,
        latitude: custForm.hasCoords ? custForm.latitude : null,
        longitude: custForm.hasCoords ? custForm.longitude : null,
      };
      if (custModal.editing) {
        await apiRequest(`/admin/customers/${custModal.editing.id}`, {
          method: 'PUT',
          body: payload,
        });
      } else {
        await apiRequest('/admin/customers', { method: 'POST', body: payload });
      }
      setCustModal({ open: false, editing: null });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ بيانات العميل');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveSpecialPrice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!specialModal) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest(`/admin/customers/${specialModal.id}/special-price`, {
        method: 'POST',
        body: {
          pricePerLiter: Number(specialForm.pricePerLiter),
          startDate: specialForm.startDate,
          endDate: specialForm.endDate || null,
          notes: specialForm.notes,
        },
      });
      setSpecialModal(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ السعر الخاص');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemoveSpecialPrice = async (priceId: number) => {
    try {
      await apiRequest(`/admin/customer-prices/${priceId}/deactivate`, { method: 'PATCH' });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إلغاء السعر الخاص');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setSubTab('customers')}
            className={`px-4 py-2 text-sm font-medium rounded-md transition-colors cursor-pointer ${
              subTab === 'customers'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            إدارة العملاء والأسعار الخاصة
          </button>
          <button
            type="button"
            onClick={() => setSubTab('areas')}
            className={`px-4 py-2 text-sm font-medium rounded-md transition-colors cursor-pointer ${
              subTab === 'areas'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            المناطق والتسعير اليدوي
          </button>
        </div>

        {subTab === 'customers' ? (
          <button
            type="button"
            onClick={() => {
              setCustForm({
                fullName: '',
                phone: '',
                areaId: areas[0] ? String(areas[0].id) : '',
                areaName: areas[0] ? areas[0].name : '',
                newAreaPricePerLiter: '',
                detailedAddress: '',
                tankCapacityLiters: '3000',
                latitude: FACTORY_COORDS.lat,
                longitude: FACTORY_COORDS.lng,
                hasCoords: false,
              });
              setCustModal({ open: true, editing: null });
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            إضافة عميل
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              setAreaForm({ name: '', description: '', pricePerLiter: '', isActive: true });
              setAreaModal({ open: true, editing: null });
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            إضافة منطقة جديدة
          </button>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}
      {infoMsg && (
        <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          {infoMsg}
        </div>
      )}

      {subTab === 'customers' ? (
        <>
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="ابحث بالاسم أو رقم الهاتف..."
                className="w-full rounded-lg border border-slate-200 bg-white pr-10 pl-3 py-2 text-sm"
              />
            </div>
            <select
              value={filterAreaId}
              onChange={(e) => setFilterAreaId(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700"
            >
              <option value="">جميع المناطق</option>
              {areas.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setShowCustomersMap((v) => !v)}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-3.5 py-2 text-sm font-medium whitespace-nowrap cursor-pointer ${
                showCustomersMap
                  ? 'border-sky-600 bg-sky-50 text-sky-800'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <MapIcon className="w-4 h-4" />
              {showCustomersMap ? 'إخفاء خريطة الزبائن' : 'خريطة استعراض الزبائن'}
            </button>
          </div>

          {/* Normal Customer Overview Map: Shows Factory + all customers as Gray Home Water Tanks */}
          {showCustomersMap && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    خريطة استعراض مواقع الزبائن (الوضع العادي)
                  </h3>
                  <p className="text-xs text-slate-500">
                    تظهر مواقع الزبائن كخزانات منزلية رمادية مع موقع المصنع (
                    {customers.filter((c) => c.latitude !== null && c.longitude !== null).length} زبون
                    لديه إحداثيات)
                  </p>
                </div>
              </div>
              <MiyahMap
                center={FACTORY_COORDS}
                zoom={12}
                heightClass="h-80"
                showFactoryPin
                pins={customers
                  .filter((c) => c.latitude !== null && c.longitude !== null)
                  .map(
                    (c): MapPinItem => ({
                      id: `dir-cust-${c.id}`,
                      lat: c.latitude!,
                      lng: c.longitude!,
                      title: c.fullName,
                      subtitle: `${c.areaName} · ${c.phone}\nسعة الخزان: ${formatLiters(
                        c.tankCapacityLiters
                      )} · الطلبات: ${c.orderCount}`,
                      kind: 'customer_normal',
                    })
                  )}
              />
              <MiyahMapLegend items={['factory', 'customer_normal']} />
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">العميل والهاتف</th>
                    <th className="py-3 px-4">المنطقة والعنوان</th>
                    <th className="py-3 px-4">سعة الخزان</th>
                    <th className="py-3 px-4">السعر الخاص</th>
                    <th className="py-3 px-4">إجمالي المسحوبات</th>
                    <th className="py-3 px-4">إجمالي المبالغ / المدفوع</th>
                    <th className="py-3 px-4">آخر طلب</th>
                    <th className="py-3 px-4">إجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {loading ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-500">
                        جاري التحميل...
                      </td>
                    </tr>
                  ) : customers.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-500">
                        لا يوجد عملاء مسجلون بعد.
                      </td>
                    </tr>
                  ) : (
                    customers.map((c) => (
                      <tr key={c.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">{c.fullName}</div>
                          <div className="text-xs text-slate-500 font-mono-num">{c.phone}</div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="text-slate-800 font-medium">{c.areaName}</div>
                          <div className="text-xs text-slate-500 max-w-[200px] truncate">
                            {c.detailedAddress || '—'}
                          </div>
                        </td>
                        <td className="py-3 px-4 tabular-nums whitespace-nowrap">
                          {formatLiters(c.tankCapacityLiters)}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          {c.activeSpecialPrice ? (
                            <div className="space-y-0.5">
                              <div className="font-bold text-sky-800 tabular-nums">
                                {formatYER(c.activeSpecialPrice.pricePerLiter)} / لتر
                              </div>
                              <div className="text-[11px] text-slate-500">
                                حتى {c.activeSpecialPrice.endDate ? formatDateOnly(c.activeSpecialPrice.endDate) : 'مفتوح'}
                              </div>
                              <button
                                type="button"
                                onClick={() => handleRemoveSpecialPrice(c.activeSpecialPrice!.id)}
                                className="text-[11px] text-rose-600 hover:underline cursor-pointer"
                              >
                                إلغاء السعر الخاص
                              </button>
                            </div>
                          ) : (
                            <span className="text-xs text-slate-400">سعر المنطقة</span>
                          )}
                        </td>
                        <td className="py-3 px-4 tabular-nums whitespace-nowrap">
                          <div className="font-medium text-slate-900">
                            {formatLiters(c.totalLiters)}
                          </div>
                          <div className="text-xs text-slate-500">{c.orderCount} طلبات</div>
                        </td>
                        <td className="py-3 px-4 tabular-nums whitespace-nowrap">
                          <div className="font-semibold text-slate-900">
                            {formatYER(c.totalAmount)}
                          </div>
                          <div className="text-xs text-emerald-700">
                            مدفوع: {formatYER(c.paidAmount)}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-500 whitespace-nowrap">
                          {formatDateOnly(c.lastOrderAt)}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setSpecialModal(c);
                                setSpecialForm({
                                  pricePerLiter: c.activeSpecialPrice
                                    ? String(c.activeSpecialPrice.pricePerLiter)
                                    : '',
                                  startDate: new Date().toISOString().slice(0, 10),
                                  endDate: '',
                                  notes: '',
                                });
                              }}
                              className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-100 cursor-pointer"
                            >
                              <Tag className="w-3.5 h-3.5" />
                              سعر خاص
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setCustForm({
                                  fullName: c.fullName,
                                  phone: c.phone,
                                  areaId: c.areaId ? String(c.areaId) : '',
                                  areaName: c.areaId ? c.areaName : '',
                                  newAreaPricePerLiter: '',
                                  detailedAddress: c.detailedAddress || '',
                                  tankCapacityLiters: String(c.tankCapacityLiters),
                                  latitude: c.latitude ?? FACTORY_COORDS.lat,
                                  longitude: c.longitude ?? FACTORY_COORDS.lng,
                                  hasCoords: c.latitude !== null && c.longitude !== null,
                                });
                                setCustModal({ open: true, editing: c });
                              }}
                              className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 cursor-pointer"
                              title="تعديل بيانات العميل"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteCustModal(c)}
                              title="حذف العميل"
                              className="rounded-md border border-rose-200 bg-rose-50 p-1.5 text-rose-700 hover:bg-rose-100 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : (
        <div className="space-y-4">
          {/* Unified Price Card for ALL Areas */}
          <form
            onSubmit={handleSaveUnifiedPrice}
            className="rounded-xl border border-sky-200 bg-white p-5 shadow-xs space-y-4"
          >
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  السعر الموحد لجميع المناطق (شامل التوصيل)
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  يُطبَّق هذا السعر تلقائياً على جميع المناطق الحالية والجديدة بالريال اليمني، مع
                  الإبقاء على الأسعار الخاصة للعملاء (إن وُجدت) وعدم التأثير على الطلبات السابقة.
                </p>
              </div>
              <div className="text-left shrink-0">
                <div className="text-[11px] text-slate-500">السعر الموحد المعتمد حالياً</div>
                <div className="text-xl font-bold text-sky-800 tabular-nums">
                  {unifiedPrice !== null ? `${formatYER(unifiedPrice)} / لتر` : 'غير محدد بعد'}
                </div>
                {unifiedUpdatedAt && (
                  <div className="text-[11px] text-slate-400">
                    آخر تحديث: {formatDateOnly(unifiedUpdatedAt)}
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3 pt-3 border-t border-slate-100">
              <div className="flex-1 max-w-xs">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  تحديد / تعديل السعر الموحد للتر (ريال يمني)
                </label>
                <input
                  type="number"
                  min={0.5}
                  step="0.5"
                  required
                  placeholder="مثال: 15"
                  value={unifiedInput}
                  onChange={(e) => setUnifiedInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num"
                />
              </div>
              <button
                type="submit"
                disabled={savingUnified}
                className="rounded-lg bg-sky-700 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {savingUnified ? 'جاري الحفظ...' : 'اعتماد السعر الموحد لجميع المناطق'}
              </button>
            </div>
          </form>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">اسم المنطقة</th>
                    <th className="py-3 px-4">الوصف</th>
                    <th className="py-3 px-4">سعر اللتر المطبق (موحد)</th>
                    <th className="py-3 px-4">الحالة</th>
                    <th className="py-3 px-4">إجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {areas.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-500">
                        لم يتم إضافة مناطق بعد. أضف مناطق مديرية الوادي وحدد سعر اللتر يدوياً.
                      </td>
                    </tr>
                  ) : (
                    areas.map((a) => (
                      <tr key={a.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-semibold text-slate-900">{a.name}</td>
                        <td className="py-3 px-4 text-slate-600 text-xs">{a.description || '—'}</td>
                        <td className="py-3 px-4 font-bold text-sky-800 tabular-nums">
                          {a.currentPricePerLiter !== null
                            ? `${formatYER(a.currentPricePerLiter)} / لتر`
                            : 'غير محدد'}
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`text-xs font-semibold ${
                              a.isActive ? 'text-emerald-700' : 'text-amber-700'
                            }`}
                          >
                            {a.isActive ? 'نشطة' : 'متوقفة مؤقتاً'}
                          </span>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setAreaForm({
                                  name: a.name,
                                  description: a.description || '',
                                  pricePerLiter:
                                    a.currentPricePerLiter !== null
                                      ? String(a.currentPricePerLiter)
                                      : '',
                                  isActive: a.isActive,
                                });
                                setAreaModal({ open: true, editing: a });
                              }}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-100 cursor-pointer"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                              تعديل / تحديث السعر
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteArea(a)}
                              className="inline-flex items-center gap-1 rounded-md border border-rose-200 px-2.5 py-1.5 text-xs text-rose-700 hover:bg-rose-50 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              حذف / تعطيل
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Area Create/Edit Modal */}
      {areaModal.open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleSaveArea}
            className="w-full max-w-md rounded-xl bg-white p-6 border border-slate-200 shadow-xl space-y-4"
          >
            <h3 className="text-base font-bold text-slate-900">
              {areaModal.editing ? 'تعديل المنطقة وسعر اللتر' : 'إضافة منطقة جديدة'}
            </h3>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">اسم المنطقة</label>
              {areaModal.editing ? (
                <input
                  type="text"
                  required
                  placeholder="مثال: حصون آل جلال، العرقين، المنين..."
                  value={areaForm.name}
                  onChange={(e) => setAreaForm({ ...areaForm, name: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              ) : (
                <AreaCombobox
                  areas={areas}
                  selectedAreaId=""
                  typedAreaName={areaForm.name}
                  required
                  showPrice
                  allowNew
                  placeholder="اكتب اسم المنطقة أو اختر منطقة سابقة لتحديث سعرها..."
                  onChange={({ areaId, areaName }) => {
                    if (areaId) {
                      const existing = areas.find((a) => String(a.id) === areaId);
                      if (existing) {
                        setAreaModal({ open: true, editing: existing });
                        setAreaForm({
                          name: existing.name,
                          description: existing.description || '',
                          pricePerLiter:
                            existing.currentPricePerLiter !== null
                              ? String(existing.currentPricePerLiter)
                              : '',
                          isActive: existing.isActive,
                        });
                        return;
                      }
                    }
                    setAreaForm({ ...areaForm, name: areaName });
                  }}
                />
              )}
            </div>
            {unifiedPrice !== null ? (
              <div className="rounded-lg border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs text-sky-900">
                سيُطبَّق السعر الموحد لجميع المناطق تلقائياً:{' '}
                <strong className="tabular-nums">{formatYER(unifiedPrice)} / لتر</strong>
              </div>
            ) : (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  سعر اللتر يدوياً (ريال يمني – شامل التوصيل)
                </label>
                <input
                  type="number"
                  min={1}
                  step="0.5"
                  required={!areaModal.editing}
                  value={areaForm.pricePerLiter}
                  onChange={(e) => setAreaForm({ ...areaForm, pricePerLiter: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num"
                />
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">وصف (اختياري)</label>
              <input
                type="text"
                value={areaForm.description}
                onChange={(e) => setAreaForm({ ...areaForm, description: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            {areaModal.editing && (
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={areaForm.isActive}
                  onChange={(e) => setAreaForm({ ...areaForm, isActive: e.target.checked })}
                />
                المنطقة نشطة ومتاحة للطلبات
              </label>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setAreaModal({ open: false, editing: null })}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 cursor-pointer"
              >
                حفظ
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Customer Create/Edit Modal with Interactive Map Pin */}
      {custModal.open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveCustomer}
            className="w-full max-w-xl rounded-xl bg-white p-6 border border-slate-200 shadow-xl space-y-4 my-8"
          >
            <h3 className="text-base font-bold text-slate-900">
              {custModal.editing ? 'تعديل ملف العميل' : 'إضافة عميل جديد'}
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">الاسم الكامل</label>
                <input
                  type="text"
                  required
                  value={custForm.fullName}
                  onChange={(e) => setCustForm({ ...custForm, fullName: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">رقم الهاتف</label>
                <input
                  type="tel"
                  required
                  value={custForm.phone}
                  onChange={(e) => setCustForm({ ...custForm, phone: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">المنطقة</label>
                <AreaCombobox
                  areas={areas}
                  selectedAreaId={custForm.areaId}
                  typedAreaName={custForm.areaName}
                  required
                  showPrice
                  allowNew
                  placeholder="اكتب اسم المنطقة أو اختر من القائمة..."
                  onChange={({ areaId, areaName }) =>
                    setCustForm({ ...custForm, areaId, areaName })
                  }
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  سعة الخزان (لتر)
                </label>
                <input
                  type="number"
                  min={500}
                  step={500}
                  required
                  value={custForm.tankCapacityLiters}
                  onChange={(e) =>
                    setCustForm({ ...custForm, tankCapacityLiters: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num"
                />
              </div>
            </div>
            {unifiedPrice === null && !custForm.areaId && custForm.areaName.trim() && (
              <div className="rounded-lg border border-sky-200 bg-sky-50/70 p-3">
                <label className="block text-xs font-medium text-sky-900 mb-1">
                  سعر اللتر للمنطقة الجديدة «{custForm.areaName.trim()}» (ريال يمني — اختياري الآن)
                </label>
                <input
                  type="number"
                  min={1}
                  step="0.5"
                  placeholder="مثال: 15 (يمكنك تركه فارغاً وتحديد السعر الموحد لاحقاً)"
                  value={custForm.newAreaPricePerLiter}
                  onChange={(e) =>
                    setCustForm({ ...custForm, newAreaPricePerLiter: e.target.value })
                  }
                  className="w-full rounded-lg border border-sky-200 bg-white px-3 py-2 text-sm font-mono-num"
                />
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">العنوان التفصيلي</label>
              <input
                type="text"
                value={custForm.detailedAddress}
                onChange={(e) => setCustForm({ ...custForm, detailedAddress: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-medium text-slate-700 inline-flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-sky-700" />
                  انقر على الخريطة لتحديد موقع المنزل
                </span>
                {custForm.hasCoords && (
                  <span className="text-[11px] font-mono-num text-slate-500">
                    {custForm.latitude.toFixed(5)}, {custForm.longitude.toFixed(5)}
                  </span>
                )}
              </div>
              <MiyahMap
                heightClass="h-48"
                selectable
                selectedPoint={
                  custForm.hasCoords
                    ? { lat: custForm.latitude, lng: custForm.longitude }
                    : null
                }
                onSelectPoint={(pt) =>
                  setCustForm({ ...custForm, latitude: pt.lat, longitude: pt.lng, hasCoords: true })
                }
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCustModal({ open: false, editing: null })}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 cursor-pointer"
              >
                حفظ العميل
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Special Customer Price Modal */}
      {specialModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleSaveSpecialPrice}
            className="w-full max-w-md rounded-xl bg-white p-6 border border-slate-200 shadow-xl space-y-4"
          >
            <h3 className="text-base font-bold text-slate-900">
              سعر خاص للعميل: {specialModal.fullName}
            </h3>
            <p className="text-xs text-slate-500">
              يتقدم السعر الخاص للعميل على سعر المنطقة خلال الفترة المحددة، ولا يؤثر على الطلبات
              السابقة.
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                سعر اللتر الخاص (ريال يمني)
              </label>
              <input
                type="number"
                min={1}
                step="0.5"
                required
                value={specialForm.pricePerLiter}
                onChange={(e) => setSpecialForm({ ...specialForm, pricePerLiter: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">تاريخ البدء</label>
                <input
                  type="date"
                  required
                  value={specialForm.startDate}
                  onChange={(e) => setSpecialForm({ ...specialForm, startDate: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  تاريخ الانتهاء (اختياري)
                </label>
                <input
                  type="date"
                  value={specialForm.endDate}
                  onChange={(e) => setSpecialForm({ ...specialForm, endDate: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">ملاحظات</label>
              <input
                type="text"
                value={specialForm.notes}
                onChange={(e) => setSpecialForm({ ...specialForm, notes: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setSpecialModal(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 cursor-pointer"
              >
                حفظ السعر الخاص
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Customer Confirmation Modal */}
      {deleteCustModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          onClick={() => !submitting && setDeleteCustModal(null)}
        >
          <div
            className="w-full max-w-md rounded-xl bg-white p-6 border border-rose-200 shadow-xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-bold text-rose-900">
              تأكيد حذف العميل: {deleteCustModal.fullName}
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              سيتم حذف ملف العميل نهائياً مع جميع طلباته ({deleteCustModal.orderCount} طلب) والمدفوعات والأسعار الخاصة المرتبطة به. لا يمكن التراجع عن هذه العملية.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setDeleteCustModal(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleDeleteCustomer}
                className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
              >
                {submitting ? 'جاري الحذف...' : 'تأكيد حذف العميل'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
