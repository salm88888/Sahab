import React, { useCallback, useEffect, useState } from 'react';
import { Check, Edit3, Plus, Search, ShieldAlert, Trash2, X } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import {
  formatDateTime,
  formatLiters,
  formatYER,
  ORDER_STATUS_META,
} from '../../lib/constants.ts';
import { AreaCombobox } from '../shared/AreaCombobox.tsx';

export interface AdminOrder {
  id: number;
  orderNumber: string;
  customerId: number;
  customerName: string;
  customerPhone: string;
  areaId: number;
  areaName: string;
  requestedLiters: number;
  deliveredLiters: number;
  remainingLiters: number;
  pricePerLiter: number;
  priceSource: string;
  totalAmount: number;
  paidAmount: number;
  remainingAmount: number;
  deliveryAddress: string;
  customerNotes: string | null;
  rejectionReason: string | null;
  status: string;
  createdAt: string;
}

interface SimpleCustomer {
  id: number;
  fullName: string;
  phone: string;
  areaId: number | null;
  areaName?: string;
  detailedAddress: string | null;
}

interface SimpleArea {
  id: number;
  name: string;
  currentPricePerLiter: number | null;
}

export const AdminOrdersSection: React.FC<{ onDataChanged?: () => void }> = ({
  onDataChanged,
}) => {
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [customers, setCustomers] = useState<SimpleCustomer[]>([]);
  const [areas, setAreas] = useState<SimpleArea[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');

  // Modals state
  const [rejectModal, setRejectModal] = useState<AdminOrder | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const [editQtyModal, setEditQtyModal] = useState<AdminOrder | null>(null);
  const [newQty, setNewQty] = useState('');

  const [priceFixModal, setPriceFixModal] = useState<AdminOrder | null>(null);
  const [fixPrice, setFixPrice] = useState('');
  const [fixReason, setFixReason] = useState('');

  const [fullEditModal, setFullEditModal] = useState<AdminOrder | null>(null);
  const [fullEditForm, setFullEditForm] = useState({
    areaId: '',
    requestedLiters: '',
    pricePerLiter: '',
    paidAmount: '',
    deliveryAddress: '',
    customerNotes: '',
    status: 'new',
  });

  const [deleteOrderModal, setDeleteOrderModal] = useState<AdminOrder | null>(null);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newOrderForm, setNewOrderForm] = useState({
    customerId: '',
    areaId: '',
    areaName: '',
    newAreaPricePerLiter: '',
    requestedLiters: '3000',
    deliveryAddress: '',
    customerNotes: '',
  });
  const [quote, setQuote] = useState<{
    pricePerLiter: number;
    totalAmount: number;
    priceSource: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (search.trim()) qs.set('q', search.trim());
      const [ordList, custList, areaList] = await Promise.all([
        apiRequest<AdminOrder[]>(`/orders?${qs.toString()}`),
        apiRequest<SimpleCustomer[]>('/admin/customers'),
        apiRequest<SimpleArea[]>('/areas'),
      ]);
      setOrders(ordList);
      setCustomers(custList);
      setAreas(areaList);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل الطلبات');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const openFullEditModal = (ord: AdminOrder) => {
    setFullEditModal(ord);
    setFullEditForm({
      areaId: String(ord.areaId),
      requestedLiters: String(ord.requestedLiters),
      pricePerLiter: String(ord.pricePerLiter),
      paidAmount: String(ord.paidAmount),
      deliveryAddress: ord.deliveryAddress || '',
      customerNotes: ord.customerNotes || '',
      status: ord.status,
    });
  };

  const handleSaveFullEditOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullEditModal) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest(`/admin/orders/${fullEditModal.id}`, {
        method: 'PUT',
        body: {
          areaId: Number(fullEditForm.areaId),
          requestedLiters: Number(fullEditForm.requestedLiters),
          pricePerLiter: Number(fullEditForm.pricePerLiter),
          paidAmount: Number(fullEditForm.paidAmount),
          deliveryAddress: fullEditForm.deliveryAddress,
          customerNotes: fullEditForm.customerNotes,
          status: fullEditForm.status,
        },
      });
      setFullEditModal(null);
      await loadData();
      onDataChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تعديل الطلب');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteOrder = async () => {
    if (!deleteOrderModal) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest(`/admin/orders/${deleteOrderModal.id}`, {
        method: 'DELETE',
      });
      setDeleteOrderModal(null);
      await loadData();
      onDataChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف الطلب');
    } finally {
      setSubmitting(false);
    }
  };

  // Live quote preview when creating order on behalf of customer
  useEffect(() => {
    const trimmedArea = newOrderForm.areaName.trim();
    if (
      !showCreateModal ||
      (!newOrderForm.areaId && !trimmedArea) ||
      !newOrderForm.requestedLiters
    ) {
      setQuote(null);
      return;
    }
    const liters = Number(newOrderForm.requestedLiters);
    if (!liters || liters < 100) {
      setQuote(null);
      return;
    }
    const qs = new URLSearchParams({
      liters: String(liters),
    });
    if (newOrderForm.areaId) qs.set('areaId', newOrderForm.areaId);
    if (trimmedArea) qs.set('areaName', trimmedArea);
    if (newOrderForm.customerId) qs.set('customerId', newOrderForm.customerId);

    apiRequest<{ pricePerLiter: number; totalAmount: number; priceSource: string }>(
      `/orders/quote?${qs.toString()}`
    )
      .then(setQuote)
      .catch(() => setQuote(null));
  }, [
    showCreateModal,
    newOrderForm.customerId,
    newOrderForm.areaId,
    newOrderForm.areaName,
    newOrderForm.requestedLiters,
  ]);

  const updateStatus = async (orderId: number, status: string, rejectionReason?: string) => {
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest(`/admin/orders/${orderId}/status`, {
        method: 'PATCH',
        body: { status, rejectionReason },
      });
      setRejectModal(null);
      setRejectReason('');
      await loadData();
      onDataChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحديث الحالة');
    } finally {
      setSubmitting(false);
    }
  };

  const handleEditQuantity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editQtyModal) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest(`/admin/orders/${editQtyModal.id}/quantity`, {
        method: 'PATCH',
        body: { requestedLiters: Number(newQty) },
      });
      setEditQtyModal(null);
      await loadData();
      onDataChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تعديل الكمية');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePriceCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!priceFixModal) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest(`/admin/orders/${priceFixModal.id}/price-correction`, {
        method: 'POST',
        body: { newPricePerLiter: Number(fixPrice), reason: fixReason },
      });
      setPriceFixModal(null);
      setFixPrice('');
      setFixReason('');
      await loadData();
      onDataChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر التصحيح المالي');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest('/orders', {
        method: 'POST',
        body: {
          customerId: Number(newOrderForm.customerId),
          areaId: newOrderForm.areaId ? Number(newOrderForm.areaId) : undefined,
          areaName: newOrderForm.areaName.trim() || undefined,
          newAreaPricePerLiter:
            !quote && newOrderForm.newAreaPricePerLiter
              ? Number(newOrderForm.newAreaPricePerLiter)
              : undefined,
          requestedLiters: Number(newOrderForm.requestedLiters),
          deliveryAddress: newOrderForm.deliveryAddress,
          customerNotes: newOrderForm.customerNotes,
          clientRequestId: `admin-ord-${Date.now()}`,
        },
      });
      setShowCreateModal(false);
      setNewOrderForm({
        customerId: '',
        areaId: '',
        areaName: '',
        newAreaPricePerLiter: '',
        requestedLiters: '3000',
        deliveryAddress: '',
        customerNotes: '',
      });
      await loadData();
      onDataChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء الطلب');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">إدارة الطلبات</h2>
          <p className="text-sm text-slate-500 mt-0.5">
            مراجعة الطلبات، اعتمادها، تعديل الكميات قبل الاعتماد، والتصحيح المالي الموثق
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreateModal(true)}
          className="inline-flex items-center justify-center gap-2 rounded-lg bg-sky-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-sky-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          إنشاء طلب لعميل
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {/* Search & Segmented Status Filter */}
      <div className="flex flex-col lg:flex-row gap-3 items-stretch lg:items-center justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="بحث برقم الطلب، اسم العميل، الهاتف، أو المنطقة..."
            className="w-full rounded-lg border border-slate-200 bg-white pr-10 pl-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-sky-600"
          />
        </div>
        <div className="flex items-center gap-1 overflow-x-auto p-1 bg-slate-100 rounded-lg">
          {[
            { id: 'all', label: 'الكل' },
            { id: 'new', label: 'جديد' },
            { id: 'approved', label: 'معتمد' },
            { id: 'assigned', label: 'مخصص لوايت' },
            { id: 'in_transit', label: 'في الطريق' },
            { id: 'partially_delivered', label: 'جزئي' },
            { id: 'delivered', label: 'مكتمل' },
            { id: 'rejected', label: 'مرفوض' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                statusFilter === tab.id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Orders Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="py-3 px-4">رقم الطلب</th>
                <th className="py-3 px-4">العميل والهاتف</th>
                <th className="py-3 px-4">المنطقة</th>
                <th className="py-3 px-4">الكمية (مطلوب / مسلم)</th>
                <th className="py-3 px-4">سعر اللتر</th>
                <th className="py-3 px-4">الإجمالي / المدفوع</th>
                <th className="py-3 px-4">الحالة</th>
                <th className="py-3 px-4">التاريخ</th>
                <th className="py-3 px-4">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {loading ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-500">
                    جاري تحميل الطلبات...
                  </td>
                </tr>
              ) : orders.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-500">
                    لا توجد طلبات مطابقة حالياً.
                  </td>
                </tr>
              ) : (
                orders.map((ord) => {
                  const meta = ORDER_STATUS_META[ord.status] || {
                    label: ord.status,
                    textClass: 'text-slate-700',
                    bgClass: 'bg-slate-50',
                  };
                  return (
                    <tr key={ord.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3 px-4 font-mono-num text-xs font-semibold text-slate-900 whitespace-nowrap">
                        {ord.orderNumber}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900">{ord.customerName}</div>
                        <div className="text-xs text-slate-500 font-mono-num">{ord.customerPhone}</div>
                      </td>
                      <td className="py-3 px-4 text-slate-700 whitespace-nowrap">{ord.areaName}</td>
                      <td className="py-3 px-4 tabular-nums whitespace-nowrap">
                        <div className="font-semibold text-slate-900">
                          {formatLiters(ord.requestedLiters)}
                        </div>
                        <div className="text-xs text-slate-500">
                          مسلم: {formatLiters(ord.deliveredLiters)} · متبقي:{' '}
                          {formatLiters(ord.remainingLiters)}
                        </div>
                      </td>
                      <td className="py-3 px-4 tabular-nums whitespace-nowrap">
                        <div className="font-medium text-slate-900">{formatYER(ord.pricePerLiter)}</div>
                        <div className="text-[11px] text-slate-500">
                          {ord.priceSource === 'customer_special'
                            ? 'سعر خاص للعميل'
                            : ord.priceSource === 'unified_standard'
                              ? 'سعر موحد لجميع المناطق'
                              : 'سعر المنطقة'}
                        </div>
                      </td>
                      <td className="py-3 px-4 tabular-nums whitespace-nowrap">
                        <div className="font-semibold text-slate-900">
                          {formatYER(ord.totalAmount)}
                        </div>
                        <div className="text-xs text-slate-500">
                          محصّل: {formatYER(ord.paidAmount)}
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className={`text-xs font-semibold ${meta.textClass}`}>
                          {meta.label}
                        </span>
                        {ord.rejectionReason && (
                          <div className="text-[11px] text-rose-600 mt-0.5 max-w-[160px] truncate">
                            السبب: {ord.rejectionReason}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-500 whitespace-nowrap">
                        {formatDateTime(ord.createdAt)}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          {['new', 'under_review'].includes(ord.status) && (
                            <>
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => updateStatus(ord.id, 'approved')}
                                title="قبول واعتماد الطلب"
                                className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 cursor-pointer"
                              >
                                <Check className="w-3.5 h-3.5" />
                                اعتماد
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditQtyModal(ord);
                                  setNewQty(String(ord.requestedLiters));
                                }}
                                title="تعديل الكمية قبل الاعتماد"
                                className="rounded-md border border-slate-200 px-2 py-1.5 text-xs text-slate-700 hover:bg-slate-100 cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setRejectModal(ord)}
                                title="رفض الطلب مع ذكر السبب"
                                className="rounded-md border border-rose-200 px-2 py-1.5 text-xs text-rose-700 hover:bg-rose-50 cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                          {!['cancelled', 'rejected'].includes(ord.status) && (
                            <button
                              type="button"
                              onClick={() => {
                                setPriceFixModal(ord);
                                setFixPrice(String(ord.pricePerLiter));
                                setFixReason('');
                              }}
                              title="تصحيح مالي موثق للسعر"
                              className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50/50 px-2 py-1.5 text-xs text-amber-800 hover:bg-amber-100 cursor-pointer"
                            >
                              <ShieldAlert className="w-3.5 h-3.5" />
                              تصحيح سعر
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openFullEditModal(ord)}
                            title="تعديل بيانات الطلب بالكامل"
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700 hover:bg-slate-100 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            تعديل
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteOrderModal(ord)}
                            title="حذف الطلب نهائياً"
                            className="rounded-md border border-rose-200 bg-rose-50 p-1.5 text-rose-700 hover:bg-rose-100 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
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

      {/* Reject Order Modal */}
      {rejectModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-6 border border-slate-200 shadow-xl">
            <h3 className="text-base font-bold text-slate-900">
              رفض الطلب #{rejectModal.orderNumber}
            </h3>
            <p className="text-xs text-slate-500 mt-1">
              يجب توضيح سبب الرفض وسيصل إشعار للعميل بذلك.
            </p>
            <textarea
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="اكتب سبب رفض الطلب..."
              className="mt-4 w-full rounded-lg border border-slate-300 p-3 text-sm focus:outline-none focus:border-sky-600"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectModal(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={submitting || !rejectReason.trim()}
                onClick={() => updateStatus(rejectModal.id, 'rejected', rejectReason)}
                className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-medium text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
              >
                تأكيد الرفض
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Quantity Modal */}
      {editQtyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleEditQuantity}
            className="w-full max-w-md rounded-xl bg-white p-6 border border-slate-200 shadow-xl"
          >
            <h3 className="text-base font-bold text-slate-900">
              تعديل كمية الطلب #{editQtyModal.orderNumber}
            </h3>
            <label className="block mt-4 text-xs font-medium text-slate-700">
              الكمية الجديدة (باللتر)
            </label>
            <input
              type="number"
              min={100}
              step={100}
              required
              value={newQty}
              onChange={(e) => setNewQty(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditQtyModal(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 cursor-pointer"
              >
                حفظ الكمية
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Financial Price Correction Modal */}
      {priceFixModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handlePriceCorrection}
            className="w-full max-w-md rounded-xl bg-white p-6 border border-slate-200 shadow-xl"
          >
            <h3 className="text-base font-bold text-slate-900">
              تصحيح مالي موثق — الطلب #{priceFixModal.orderNumber}
            </h3>
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5 mt-2">
              سيتم حفظ القيمة القديمة ({formatYER(priceFixModal.pricePerLiter)}) والقيمة الجديدة وسبب
              التعديل بشكل دائم في سجل التدقيق (Audit Log).
            </p>
            <label className="block mt-4 text-xs font-medium text-slate-700">
              سعر اللتر الجديد (ريال يمني)
            </label>
            <input
              type="number"
              min={1}
              step="0.5"
              required
              value={fixPrice}
              onChange={(e) => setFixPrice(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num"
            />
            <label className="block mt-3 text-xs font-medium text-slate-700">
              سبب التصحيح المالي (إلزامي)
            </label>
            <textarea
              rows={3}
              required
              minLength={4}
              value={fixReason}
              onChange={(e) => setFixReason(e.target.value)}
              placeholder="مثال: تصحيح اتفاق سعر خاص مع العميل..."
              className="mt-1.5 w-full rounded-lg border border-slate-300 p-2.5 text-sm"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPriceFixModal(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700 cursor-pointer"
              >
                اعتماد التصحيح المالي
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create Order for Customer Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleCreateOrder}
            className="w-full max-w-lg rounded-xl bg-white p-6 border border-slate-200 shadow-xl space-y-4"
          >
            <h3 className="text-base font-bold text-slate-900">إنشاء طلب مياه جديد</h3>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">العميل</label>
              <select
                required
                value={newOrderForm.customerId}
                onChange={(e) => {
                  const cid = e.target.value;
                  const cust = customers.find((c) => String(c.id) === cid);
                  const matchedArea = areas.find((a) => a.id === cust?.areaId);
                  setNewOrderForm((prev) => ({
                    ...prev,
                    customerId: cid,
                    areaId: cust?.areaId ? String(cust.areaId) : prev.areaId,
                    areaName: matchedArea?.name || cust?.areaName || prev.areaName,
                    deliveryAddress: cust?.detailedAddress || prev.deliveryAddress,
                  }));
                }}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                <option value="">اختر العميل...</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.fullName} — {c.phone}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">المنطقة</label>
                <AreaCombobox
                  areas={areas}
                  selectedAreaId={newOrderForm.areaId}
                  typedAreaName={newOrderForm.areaName}
                  required
                  showPrice
                  allowNew
                  placeholder="اكتب اسم المنطقة أو اختر من القائمة..."
                  onChange={({ areaId, areaName }) =>
                    setNewOrderForm({ ...newOrderForm, areaId, areaName })
                  }
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  الكمية المطلوبة (لتر)
                </label>
                <input
                  type="number"
                  min={100}
                  step={100}
                  required
                  value={newOrderForm.requestedLiters}
                  onChange={(e) =>
                    setNewOrderForm({ ...newOrderForm, requestedLiters: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">عنوان التوصيل</label>
              <input
                type="text"
                required
                value={newOrderForm.deliveryAddress}
                onChange={(e) =>
                  setNewOrderForm({ ...newOrderForm, deliveryAddress: e.target.value })
                }
                placeholder="العنوان التفصيلي في مديرية الوادي..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">ملاحظات إضافية</label>
              <input
                type="text"
                value={newOrderForm.customerNotes}
                onChange={(e) =>
                  setNewOrderForm({ ...newOrderForm, customerNotes: e.target.value })
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            {!quote && (newOrderForm.areaId || newOrderForm.areaName.trim()) && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3.5 space-y-2">
                <label className="block text-xs font-semibold text-amber-900">
                  هذه المنطقة غير مسعّرة بعد — حدد سعر اللتر يدوياً (ر.ي/لتر شامل التوصيل) لاعتماد الطلب:
                </label>
                <input
                  type="number"
                  min={1}
                  step="0.5"
                  placeholder="مثال: 15"
                  value={newOrderForm.newAreaPricePerLiter}
                  onChange={(e) =>
                    setNewOrderForm({ ...newOrderForm, newAreaPricePerLiter: e.target.value })
                  }
                  className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm font-mono-num"
                />
                {Number(newOrderForm.newAreaPricePerLiter) > 0 &&
                  Number(newOrderForm.requestedLiters) >= 100 && (
                    <div className="flex justify-between text-xs font-bold text-amber-900 pt-1">
                      <span>الإجمالي المتوقع:</span>
                      <span className="tabular-nums">
                        {formatYER(
                          Number(newOrderForm.newAreaPricePerLiter) *
                            Number(newOrderForm.requestedLiters)
                        )}
                      </span>
                    </div>
                  )}
              </div>
            )}

            {quote && (
              <div className="rounded-lg bg-sky-50 border border-sky-200 p-3.5 text-sm">
                <div className="flex justify-between">
                  <span className="text-slate-600">سعر اللتر المعتمد (شامل التوصيل):</span>
                  <span className="font-semibold text-slate-900 tabular-nums">
                    {formatYER(quote.pricePerLiter)}{' '}
                    <span className="text-xs font-normal text-sky-700">
                      (
                      {quote.priceSource === 'customer_special'
                        ? 'سعر خاص'
                        : quote.priceSource === 'unified_standard'
                          ? 'سعر موحد'
                          : 'سعر المنطقة'}
                      )
                    </span>
                  </span>
                </div>
                <div className="flex justify-between mt-1.5 pt-1.5 border-t border-sky-200">
                  <span className="font-semibold text-slate-900">الإجمالي (دفع نقدي عند الاستلام):</span>
                  <span className="font-bold text-sky-800 text-base tabular-nums">
                    {formatYER(quote.totalAmount)}
                  </span>
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={
                  submitting ||
                  (!quote && !(Number(newOrderForm.newAreaPricePerLiter) > 0))
                }
                className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 disabled:opacity-50 cursor-pointer"
              >
                تأكيد الطلب
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Full Edit Order Modal */}
      {fullEditModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto"
          onClick={() => !submitting && setFullEditModal(null)}
        >
          <form
            onSubmit={handleSaveFullEditOrder}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-xl bg-white p-6 border border-slate-200 shadow-xl space-y-4 my-8"
          >
            <h3 className="text-base font-bold text-slate-900">
              تعديل الطلب #{fullEditModal.orderNumber} — {fullEditModal.customerName}
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">المنطقة</label>
                <select
                  required
                  value={fullEditForm.areaId}
                  onChange={(e) => setFullEditForm({ ...fullEditForm, areaId: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  {areas.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">حالة الطلب</label>
                <select
                  value={fullEditForm.status}
                  onChange={(e) => setFullEditForm({ ...fullEditForm, status: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  {Object.entries(ORDER_STATUS_META).map(([key, meta]) => (
                    <option key={key} value={key}>
                      {meta.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  الكمية المطلوبة (لتر)
                </label>
                <input
                  type="number"
                  min={100}
                  step={100}
                  required
                  value={fullEditForm.requestedLiters}
                  onChange={(e) =>
                    setFullEditForm({ ...fullEditForm, requestedLiters: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  سعر اللتر (ريال)
                </label>
                <input
                  type="number"
                  min={0.01}
                  step="0.01"
                  required
                  value={fullEditForm.pricePerLiter}
                  onChange={(e) =>
                    setFullEditForm({ ...fullEditForm, pricePerLiter: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  المبلغ المدفوع (ريال)
                </label>
                <input
                  type="number"
                  min={0}
                  step="1"
                  required
                  value={fullEditForm.paidAmount}
                  onChange={(e) =>
                    setFullEditForm({ ...fullEditForm, paidAmount: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  عنوان التوصيل
                </label>
                <input
                  type="text"
                  required
                  value={fullEditForm.deliveryAddress}
                  onChange={(e) =>
                    setFullEditForm({ ...fullEditForm, deliveryAddress: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">ملاحظات</label>
                <textarea
                  rows={2}
                  value={fullEditForm.customerNotes}
                  onChange={(e) =>
                    setFullEditForm({ ...fullEditForm, customerNotes: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setFullEditModal(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 disabled:opacity-50 cursor-pointer"
              >
                {submitting ? 'جاري الحفظ...' : 'حفظ التعديلات'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Order Confirmation Modal */}
      {deleteOrderModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          onClick={() => !submitting && setDeleteOrderModal(null)}
        >
          <div
            className="w-full max-w-md rounded-xl bg-white p-6 border border-rose-200 shadow-xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-bold text-rose-900">
              تأكيد حذف الطلب #{deleteOrderModal.orderNumber}
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              سيتم حذف هذا الطلب ({deleteOrderModal.customerName} —{' '}
              {formatLiters(deleteOrderModal.requestedLiters)}) مع عمليات التسليم والمدفوعات المرتبطة به وتحديث إجمالي الرحلات المرتبطة.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setDeleteOrderModal(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleDeleteOrder}
                className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
              >
                {submitting ? 'جاري الحذف...' : 'تأكيد حذف الطلب'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
