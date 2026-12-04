import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Plus, Trash2, Truck, AlertTriangle } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import {
  formatDateTime,
  formatLiters,
  TRIP_STATUS_META,
} from '../../lib/constants.ts';
import { formatDieselLiters, formatDistanceKm } from '../../lib/routeMetrics.ts';
import type { AdminOrder } from './AdminOrdersSection.tsx';

export interface TankerItem {
  id: number;
  name: string;
  plateNumber: string;
  capacityLiters: number;
  defaultDriverId: number | null;
  defaultDriverName: string | null;
  status: string;
  notes: string | null;
  totalTrips: number;
  totalAssignedLiters: number;
  totalDeliveredLiters: number;
  totalRemainingLiters: number;
}

interface DriverOption {
  id: number;
  fullName: string;
  phone: string;
  isActive: boolean;
}

export interface TripItem {
  id: number;
  tripNumber: string;
  tankerId: number;
  tankerName: string;
  tankerCapacity: number;
  tankerPlate: string;
  driverId: number;
  driverName: string;
  driverPhone: string;
  assignedTotalLiters: number;
  deliveredTotalLiters: number;
  remainingLoadLiters: number;
  status: string;
  approvedAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  createdAt: string;
  distanceKm?: number;
  dieselLiters?: number;
  dieselRatePer100Km?: number;
  orders: Array<{
    orderId: number;
    orderNumber: string;
    customerName: string;
    areaName: string;
    allocatedLiters: number;
    deliveredLiters: number;
    remainingLiters: number;
    tripOrderStatus: string;
  }>;
}

export const AdminTripsTankersSection: React.FC<{ onDataChanged?: () => void }> = ({
  onDataChanged,
}) => {
  const [tankers, setTankers] = useState<TankerItem[]>([]);
  const [drivers, setDrivers] = useState<DriverOption[]>([]);
  const [trips, setTrips] = useState<TripItem[]>([]);
  const [eligibleOrders, setEligibleOrders] = useState<AdminOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Add tanker modal
  const [showTankerModal, setShowTankerModal] = useState(false);
  const [tankerForm, setTankerForm] = useState({
    name: '',
    plateNumber: '',
    capacityLiters: '3000',
    defaultDriverId: '',
    notes: '',
  });

  // Create Trip modal (with multi-order & live capacity verification)
  const [showTripModal, setShowTripModal] = useState(false);
  const [tripTankerId, setTripTankerId] = useState('');
  const [tripDriverId, setTripDriverId] = useState('');
  const [tripNotes, setTripNotes] = useState('');
  const [selectedAllocations, setSelectedAllocations] = useState<Record<number, number>>({});

  // Delete single / bulk trips modals
  const [deleteTripModal, setDeleteTripModal] = useState<TripItem | null>(null);
  const [bulkDeleteMode, setBulkDeleteMode] = useState<'completed' | 'all' | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [tk, dr, tr, ords] = await Promise.all([
        apiRequest<TankerItem[]>('/admin/tankers'),
        apiRequest<DriverOption[]>('/admin/drivers'),
        apiRequest<TripItem[]>('/trips'),
        apiRequest<AdminOrder[]>('/orders'),
      ]);
      setTankers(tk);
      setDrivers(dr.filter((d) => d.isActive));
      setTrips(tr);
      setEligibleOrders(
        ords.filter(
          (o) =>
            ['approved', 'partially_delivered'].includes(o.status) && o.remainingLiters > 0
        )
      );
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات الوايتات والرحلات');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleDeleteTrip = async () => {
    if (!deleteTripModal) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest(`/admin/trips/${deleteTripModal.id}`, {
        method: 'DELETE',
      });
      setDeleteTripModal(null);
      await loadAll();
      onDataChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف الرحلة');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBulkDeleteTrips = async () => {
    if (!bulkDeleteMode) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest('/admin/trips/delete-bulk', {
        method: 'POST',
        body: { mode: bulkDeleteMode },
      });
      setBulkDeleteMode(null);
      await loadAll();
      onDataChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف الرحلات');
    } finally {
      setSubmitting(false);
    }
  };

  const selectedTanker = tankers.find((t) => String(t.id) === tripTankerId);
  const totalSelectedLiters = Object.values(selectedAllocations).reduce(
    (sum, v) => sum + (Number(v) || 0),
    0
  );
  const capacityExceeded =
    Boolean(selectedTanker) && totalSelectedLiters > (selectedTanker?.capacityLiters || 0);

  const toggleOrderSelection = (ord: AdminOrder) => {
    setSelectedAllocations((prev) => {
      const next = { ...prev };
      if (next[ord.id] !== undefined) {
        delete next[ord.id];
      } else {
        next[ord.id] = ord.remainingLiters;
      }
      return next;
    });
  };

  const handleCreateTanker = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest('/admin/tankers', {
        method: 'POST',
        body: {
          name: tankerForm.name,
          plateNumber: tankerForm.plateNumber,
          capacityLiters: Number(tankerForm.capacityLiters),
          defaultDriverId: tankerForm.defaultDriverId ? Number(tankerForm.defaultDriverId) : null,
          notes: tankerForm.notes,
        },
      });
      setShowTankerModal(false);
      setTankerForm({ name: '', plateNumber: '', capacityLiters: '3000', defaultDriverId: '', notes: '' });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إضافة الوايت');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAssignDefaultDriver = async (tankerId: number, driverId: string) => {
    try {
      await apiRequest(`/admin/tankers/${tankerId}`, {
        method: 'PUT',
        body: { defaultDriverId: driverId ? Number(driverId) : null },
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر ربط السائق بالوايت');
    }
  };

  const handleCreateTrip = async (e: React.FormEvent) => {
    e.preventDefault();
    if (capacityExceeded) return;
    const items = Object.entries(selectedAllocations)
      .filter(([, liters]) => liters > 0)
      .map(([orderId, allocatedLiters]) => ({
        orderId: Number(orderId),
        allocatedLiters: Number(allocatedLiters),
      }));

    if (items.length === 0) {
      setError('يرجى اختيار طلب واحد على الأقل للرحلة');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await apiRequest('/admin/trips', {
        method: 'POST',
        body: {
          tankerId: Number(tripTankerId),
          driverId: Number(tripDriverId),
          items,
          notes: tripNotes,
        },
      });
      setShowTripModal(false);
      setSelectedAllocations({});
      setTripNotes('');
      await loadAll();
      onDataChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء الرحلة');
    } finally {
      setSubmitting(false);
    }
  };

  const handleApproveTrip = async (tripId: number) => {
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest(`/admin/trips/${tripId}/approve`, { method: 'POST' });
      await loadAll();
      onDataChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر اعتماد الرحلة');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-8">
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {/* Tankers Fleet Management */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-slate-900">أسطول الوايتات والسعات القصوى</h2>
            <p className="text-sm text-slate-500 mt-0.5">
              يتحقق النظام تلقائياً من عدم تجاوز إجمالي حمولة الطلبات لسعة الوايت القصوى
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowTankerModal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              إضافة وايت جديد
            </button>
            <button
              type="button"
              onClick={() => {
                setShowTripModal(true);
                setSelectedAllocations({});
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Truck className="w-4 h-4" />
              إنشاء رحلة توزيع
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {tankers.map((t) => (
            <div
              key={t.id}
              className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between gap-4"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">{t.name}</h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      اللوحة: {t.plateNumber} ·{' '}
                      <span
                        className={
                          t.status === 'on_trip'
                            ? 'text-cyan-700 font-semibold'
                            : t.status === 'maintenance'
                            ? 'text-amber-700 font-semibold'
                            : 'text-emerald-700 font-semibold'
                        }
                      >
                        {t.status === 'on_trip'
                          ? 'في رحلة حالياً'
                          : t.status === 'maintenance'
                          ? 'في الصيانة'
                          : 'جاهز للتحميل'}
                      </span>
                    </p>
                  </div>
                  <div className="text-left">
                    <div className="text-lg font-bold text-sky-800 tabular-nums">
                      {formatLiters(t.capacityLiters)}
                    </div>
                    <div className="text-[11px] text-slate-500">السعة القصوى</div>
                  </div>
                </div>

                <div className="mt-4 grid grid-cols-3 gap-2 pt-3 border-t border-slate-100 text-center">
                  <div>
                    <div className="text-sm font-bold text-slate-900 tabular-nums">
                      {t.totalTrips}
                    </div>
                    <div className="text-[11px] text-slate-500">الرحلات</div>
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-900 tabular-nums">
                      {t.totalDeliveredLiters.toLocaleString('en-US')}
                    </div>
                    <div className="text-[11px] text-slate-500">لتر مسلّم</div>
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-900 tabular-nums">
                      {t.totalRemainingLiters.toLocaleString('en-US')}
                    </div>
                    <div className="text-[11px] text-slate-500">لتر متبقي</div>
                  </div>
                </div>
              </div>

              <div className="pt-3 border-t border-slate-100">
                <label className="block text-xs text-slate-500 mb-1">السائق المرتبط بالوايت</label>
                <select
                  value={t.defaultDriverId ? String(t.defaultDriverId) : ''}
                  onChange={(e) => handleAssignDefaultDriver(t.id, e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm text-slate-800"
                >
                  <option value="">غير محدد</option>
                  {drivers.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.fullName} ({d.phone})
                    </option>
                  ))}
                </select>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Trips Table & Approval */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-lg font-bold text-slate-900">سجل الرحلات واعتماد الانطلاق</h3>
          {trips.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {trips.some((t) => t.status === 'completed' || t.status === 'cancelled') && (
                <button
                  type="button"
                  onClick={() => setBulkDeleteMode('completed')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  حذف الرحلات المكتملة
                </button>
              )}
              <button
                type="button"
                onClick={() => setBulkDeleteMode('all')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                حذف جميع الرحلات
              </button>
            </div>
          )}
        </div>
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">رقم الرحلة</th>
                  <th className="py-3 px-4">الوايت والسائق</th>
                  <th className="py-3 px-4">الطلبات المحمّلة</th>
                  <th className="py-3 px-4">الحمولة / السعة</th>
                  <th className="py-3 px-4">المسلّم / المتبقي</th>
                  <th className="py-3 px-4">الحالة</th>
                  <th className="py-3 px-4">التوقيت</th>
                  <th className="py-3 px-4">إجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {loading ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-slate-500">
                      جاري التحميل...
                    </td>
                  </tr>
                ) : trips.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-slate-500">
                      لم يتم إنشاء أي رحلات بعد.
                    </td>
                  </tr>
                ) : (
                  trips.map((tr) => {
                    const meta = TRIP_STATUS_META[tr.status] || {
                      label: tr.status,
                      textClass: 'text-slate-700',
                    };
                    const loadRatio = Math.min(
                      100,
                      Math.round((tr.assignedTotalLiters / tr.tankerCapacity) * 100)
                    );
                    return (
                      <tr key={tr.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-mono-num text-xs font-semibold text-slate-900 whitespace-nowrap">
                          {tr.tripNumber}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="font-medium text-slate-900">{tr.tankerName}</div>
                          <div className="text-xs text-slate-500">{tr.driverName}</div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="space-y-0.5 text-xs text-slate-700">
                            {tr.orders.map((o) => (
                              <div key={o.orderId}>
                                #{o.orderNumber} — {o.customerName} ({formatLiters(o.allocatedLiters)})
                              </div>
                            ))}
                          </div>
                        </td>
                        <td className="py-3 px-4 tabular-nums whitespace-nowrap">
                          <div className="text-xs font-semibold text-slate-900">
                            {tr.assignedTotalLiters.toLocaleString('en-US')} /{' '}
                            {tr.tankerCapacity.toLocaleString('en-US')} لتر
                          </div>
                          <div className="w-28 h-1.5 bg-slate-100 rounded-full mt-1 overflow-hidden">
                            <div
                              className="h-full bg-sky-600 rounded-full"
                              style={{ width: `${loadRatio}%` }}
                            />
                          </div>
                        </td>
                        <td className="py-3 px-4 tabular-nums text-xs whitespace-nowrap">
                          <div className="text-emerald-700 font-medium">
                            مسلم: {formatLiters(tr.deliveredTotalLiters)}
                          </div>
                          <div className="text-slate-500">
                            متبقي: {formatLiters(tr.remainingLoadLiters)}
                          </div>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className={`text-xs font-semibold ${meta.textClass}`}>
                            {meta.label}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-500 whitespace-nowrap">
                          <div>إنشاء: {formatDateTime(tr.createdAt)}</div>
                          {tr.startedAt && <div>بدء: {formatDateTime(tr.startedAt)}</div>}
                          {tr.endedAt && <div>عودة/انتهاء: {formatDateTime(tr.endedAt)}</div>}
                          {(tr.distanceKm ?? 0) > 0 && (
                            <div className="mt-1 font-semibold text-sky-800 tabular-nums">
                              {formatDistanceKm(tr.distanceKm)} · {formatDieselLiters(tr.dieselLiters)}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            {tr.status === 'draft' && (
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => handleApproveTrip(tr.id)}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-800 cursor-pointer"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                اعتماد الرحلة
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() => setDeleteTripModal(tr)}
                              title="حذف الرحلة وسجل GPS المرتبط بها"
                              className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              حذف
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Add Tanker Modal */}
      {showTankerModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleCreateTanker}
            className="w-full max-w-md rounded-xl bg-white p-6 border border-slate-200 shadow-xl space-y-4"
          >
            <h3 className="text-base font-bold text-slate-900">إضافة وايت جديد للأسطول</h3>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">اسم الوايت</label>
              <input
                type="text"
                required
                placeholder="مثال: الوايت الثالث"
                value={tankerForm.name}
                onChange={(e) => setTankerForm({ ...tankerForm, name: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">رقم اللوحة</label>
                <input
                  type="text"
                  required
                  value={tankerForm.plateNumber}
                  onChange={(e) => setTankerForm({ ...tankerForm, plateNumber: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  السعة القصوى (لتر)
                </label>
                <input
                  type="number"
                  min={500}
                  step={500}
                  required
                  value={tankerForm.capacityLiters}
                  onChange={(e) => setTankerForm({ ...tankerForm, capacityLiters: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                السائق الافتراضي (اختياري)
              </label>
              <select
                value={tankerForm.defaultDriverId}
                onChange={(e) => setTankerForm({ ...tankerForm, defaultDriverId: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                <option value="">بدون ربط حالياً</option>
                {drivers.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.fullName}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowTankerModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 cursor-pointer"
              >
                حفظ الوايت
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create Trip Modal with Strict Capacity Verification */}
      {showTripModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <form
            onSubmit={handleCreateTrip}
            className="w-full max-w-2xl rounded-xl bg-white p-6 border border-slate-200 shadow-xl space-y-4 my-8"
          >
            <h3 className="text-base font-bold text-slate-900">
              إنشاء رحلة توزيع وتخصيص الوايت والطلبات
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">اختر الوايت</label>
                <select
                  required
                  value={tripTankerId}
                  onChange={(e) => {
                    const tid = e.target.value;
                    setTripTankerId(tid);
                    const tk = tankers.find((t) => String(t.id) === tid);
                    if (tk?.defaultDriverId) {
                      setTripDriverId(String(tk.defaultDriverId));
                    }
                  }}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="">اختر الوايت...</option>
                  {tankers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} — سعة {t.capacityLiters.toLocaleString('en-US')} لتر
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">اختر السائق</label>
                <select
                  required
                  value={tripDriverId}
                  onChange={(e) => setTripDriverId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="">اختر السائق...</option>
                  {drivers.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.fullName} — {d.phone}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Live Tanker Capacity Meter */}
            {selectedTanker && (
              <div
                className={`rounded-lg border p-3.5 ${
                  capacityExceeded
                    ? 'border-rose-300 bg-rose-50 text-rose-900'
                    : 'border-sky-200 bg-sky-50 text-sky-900'
                }`}
              >
                <div className="flex items-center justify-between text-sm font-semibold">
                  <span>إجمالي الحمولة المخصصة / السعة القصوى</span>
                  <span className="font-mono-num">
                    {totalSelectedLiters.toLocaleString('en-US')} /{' '}
                    {selectedTanker.capacityLiters.toLocaleString('en-US')} لتر
                  </span>
                </div>
                <div className="w-full h-2 bg-white rounded-full mt-2 overflow-hidden">
                  <div
                    className={`h-full transition-all ${
                      capacityExceeded ? 'bg-rose-600' : 'bg-sky-600'
                    }`}
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round((totalSelectedLiters / selectedTanker.capacityLiters) * 100)
                      )}%`,
                    }}
                  />
                </div>
                {capacityExceeded && (
                  <div className="flex items-center gap-1.5 text-xs font-medium text-rose-700 mt-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    لا يمكن تجاوز السعة القصوى للوايت! يرجى تقليل الكميات أو اختيار الوايت الأكبر.
                  </div>
                )}
              </div>
            )}

            {/* Eligible Orders Selection */}
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-2">
                الطلبات المعتمدة الجاهزة للتحميل (يمكن تحميل عدة طلبات في رحلة واحدة)
              </label>
              {eligibleOrders.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-300 p-4 text-center text-xs text-slate-500">
                  لا توجد طلبات معتمدة حالياً. يرجى اعتماد الطلبات أولاً من قسم إدارة الطلبات.
                </div>
              ) : (
                <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200">
                  {eligibleOrders.map((ord) => {
                    const checked = selectedAllocations[ord.id] !== undefined;
                    return (
                      <div
                        key={ord.id}
                        className="flex items-center justify-between gap-3 p-3 hover:bg-slate-50"
                      >
                        <label className="flex items-center gap-3 cursor-pointer flex-1">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleOrderSelection(ord)}
                            className="w-4 h-4 rounded border-slate-300 text-sky-700"
                          />
                          <div>
                            <div className="text-sm font-medium text-slate-900">
                              #{ord.orderNumber} — {ord.customerName}
                            </div>
                            <div className="text-xs text-slate-500">
                              {ord.areaName} · المتبقي: {formatLiters(ord.remainingLiters)}
                            </div>
                          </div>
                        </label>
                        {checked && (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              min={100}
                              max={ord.remainingLiters}
                              step={100}
                              value={selectedAllocations[ord.id]}
                              onChange={(e) =>
                                setSelectedAllocations({
                                  ...selectedAllocations,
                                  [ord.id]: Number(e.target.value),
                                })
                              }
                              className="w-24 rounded-md border border-slate-300 px-2 py-1 text-xs font-mono-num text-left"
                            />
                            <span className="text-xs text-slate-500">لتر</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                ملاحظات للرحلة (اختياري)
              </label>
              <input
                type="text"
                value={tripNotes}
                onChange={(e) => setTripNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowTripModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={submitting || capacityExceeded || totalSelectedLiters <= 0}
                className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 disabled:opacity-50 cursor-pointer"
              >
                إنشاء الرحلة (مسودة للاعتماد)
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Single Trip Modal */}
      {deleteTripModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          onClick={() => !submitting && setDeleteTripModal(null)}
        >
          <div
            className="w-full max-w-md rounded-xl bg-white p-6 border border-rose-200 shadow-xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-bold text-rose-900">
              تأكيد حذف الرحلة #{deleteTripModal.tripNumber}
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              سيتم حذف هذه الرحلة ({deleteTripModal.tankerName} — {deleteTripModal.driverName}) مع جميع نقاط مسار GPS وعمليات التسليم المرتبطة بها وإعادة تحديث حالة الوايت والطلبات.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setDeleteTripModal(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleDeleteTrip}
                className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
              >
                {submitting ? 'جاري الحذف...' : 'تأكيد حذف الرحلة'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Delete Trips Modal */}
      {bulkDeleteMode && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          onClick={() => !submitting && setBulkDeleteMode(null)}
        >
          <div
            className="w-full max-w-md rounded-xl bg-white p-6 border border-rose-200 shadow-xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-bold text-rose-900">
              {bulkDeleteMode === 'completed'
                ? 'تأكيد حذف جميع الرحلات المكتملة والملغاة'
                : 'تأكيد حذف جميع الرحلات في النظام'}
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              سيتم حذف الرحلات المحددة ومسارات GPS وعمليات التسليم المرتبطة بها بشكل نهائي ولا يمكن التراجع عن ذلك.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setBulkDeleteMode(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleBulkDeleteTrips}
                className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
              >
                {submitting ? 'جاري الحذف...' : 'تأكيد الحذف'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
