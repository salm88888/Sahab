import React, { useMemo, useState } from 'react';
import { ClipboardPlus, LocateFixed, MapPin, Search, UserPlus, X } from 'lucide-react';
import { FACTORY_COORDS, formatLiters, formatYER } from '../../lib/constants.ts';
import { MiyahMap } from '../maps/MiyahMap.tsx';
import { AreaChoice, AreaCombobox } from '../shared/AreaCombobox.tsx';

export interface DriverCustomerOption {
  id: number | null;
  clientEventId?: string | null;
  fullName: string;
  phone: string;
  areaId: number | null;
  areaName: string | null;
  detailedAddress: string | null;
  latitude: number | null;
  longitude: number | null;
  tankCapacityLiters: number;
  isOfflinePending?: boolean;
}

interface AddCustomerModalProps {
  open: boolean;
  isOnline: boolean;
  areas: AreaChoice[];
  defaultCoords: { lat: number; lng: number } | null;
  submitting: boolean;
  onClose: () => void;
  onLocate: () => Promise<{ lat: number; lng: number } | null>;
  onSubmit: (payload: {
    fullName: string;
    phone: string;
    areaId: number | null;
    areaName: string;
    detailedAddress: string;
    latitude: number | null;
    longitude: number | null;
    tankCapacityLiters: number;
    notes: string;
  }) => Promise<void>;
}

export const DriverAddCustomerModal: React.FC<AddCustomerModalProps> = ({
  open,
  isOnline,
  areas,
  defaultCoords,
  submitting,
  onClose,
  onLocate,
  onSubmit,
}) => {
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [areaId, setAreaId] = useState('');
  const [areaName, setAreaName] = useState('');
  const [detailedAddress, setDetailedAddress] = useState('');
  const [tankCapacity, setTankCapacity] = useState('3000');
  const [notes, setNotes] = useState('');
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(defaultCoords);
  const [focusPoint, setFocusPoint] = useState<{ lat: number; lng: number; zoom?: number } | null>(
    null
  );
  const [locating, setLocating] = useState(false);

  if (!open) return null;

  const activeCoords = coords || defaultCoords;

  const handleCaptureGps = async () => {
    setLocating(true);
    const fix = await onLocate();
    if (fix) {
      setCoords(fix);
      setFocusPoint({ lat: fix.lat, lng: fix.lng, zoom: 16 });
    }
    setLocating(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSubmit({
      fullName: fullName.trim(),
      phone: phone.trim(),
      areaId: areaId ? Number(areaId) : null,
      areaName: areaName.trim(),
      detailedAddress: detailedAddress.trim(),
      latitude: activeCoords?.lat ?? null,
      longitude: activeCoords?.lng ?? null,
      tankCapacityLiters: Number(tankCapacity) || 3000,
      notes: notes.trim(),
    });
    setFullName('');
    setPhone('');
    setAreaId('');
    setAreaName('');
    setDetailedAddress('');
    setTankCapacity('3000');
    setNotes('');
    setCoords(null);
    setFocusPoint(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-3 sm:p-4 overflow-y-auto"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[92vh] overflow-y-auto rounded-2xl bg-white p-5 border border-slate-200 shadow-2xl space-y-4 my-auto"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-sky-50 text-sky-700 flex items-center justify-center">
              <UserPlus className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">إضافة عميل جديد</h3>
              <p className="text-[11px] text-slate-500">
                {isOnline
                  ? 'يُحفظ مباشرة في النظام مع موقع الخزان على الخريطة'
                  : 'وضع عدم الاتصال — سيُحفظ محلياً ويُرفع فور عودة الإنترنت'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">اسم العميل *</label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="الاسم الكامل"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">رقم الهاتف *</label>
            <input
              type="tel"
              required
              dir="ltr"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="77XXXXXXX"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num text-left"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">المنطقة</label>
          <AreaCombobox
            areas={areas}
            selectedAreaId={areaId}
            typedAreaName={areaName}
            onChange={(val) => {
              setAreaId(val.areaId);
              setAreaName(val.areaName);
            }}
            showPrice={false}
            placeholder="اكتب اسم المنطقة أو اختر من القائمة..."
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">العنوان التفصيلي</label>
            <input
              type="text"
              value={detailedAddress}
              onChange={(e) => setDetailedAddress(e.target.value)}
              placeholder="الحي / المعلم القريب"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">سعة الخزان (لتر)</label>
            <input
              type="number"
              min={500}
              max={50000}
              step={100}
              value={tankCapacity}
              onChange={(e) => setTankCapacity(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num"
            />
          </div>
        </div>

        {/* Interactive Map Pin Picker for Customer Home Tank Location */}
        <div className="rounded-xl border border-sky-200 bg-sky-50/40 p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-sky-700" />
                تحديد موقع منزل العميل على الخريطة (وضع دبوس)
              </div>
              <div className="text-[11px] text-slate-600 mt-0.5">
                اضغط على الخريطة لوضع دبوس الخزان أو اسحبه بدقة
              </div>
            </div>
            <button
              type="button"
              disabled={locating}
              onClick={handleCaptureGps}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-300 bg-white px-3 py-1.5 text-xs font-semibold text-sky-800 hover:bg-sky-50 cursor-pointer shrink-0"
            >
              <LocateFixed className="w-3.5 h-3.5" />
              {locating ? 'جاري التحديد...' : 'موقعي الحالي (GPS)'}
            </button>
          </div>

          <MiyahMap
            center={activeCoords || FACTORY_COORDS}
            focusPoint={focusPoint}
            zoom={14}
            heightClass="h-52"
            selectable
            selectedPoint={activeCoords}
            selectedPinKind="customer_normal"
            onSelectPoint={(pt) => {
              setCoords(pt);
            }}
            showFactoryPin
          />

          <div className="flex items-center justify-between text-[11px] text-slate-600 font-mono-num">
            <span>
              {activeCoords
                ? `الإحداثيات المحددة: ${activeCoords.lat.toFixed(6)}, ${activeCoords.lng.toFixed(6)}`
                : 'انقر على الخريطة أو اضغط «موقعي الحالي» لتحديد الدبوس'}
            </span>
            {activeCoords && (
              <button
                type="button"
                onClick={() => setCoords(null)}
                className="font-sans text-rose-600 hover:underline cursor-pointer"
              >
                مسح الدبوس
              </button>
            )}
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">ملاحظات (اختياري)</label>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="أي تفاصيل إضافية..."
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
          >
            إلغاء
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-lg bg-sky-700 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-800 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? 'جاري الحفظ...' : isOnline ? 'حفظ العميل' : 'حفظ محلياً للمزامنة'}
          </button>
        </div>
      </form>
    </div>
  );
};

interface AddOrderModalProps {
  open: boolean;
  isOnline: boolean;
  customers: DriverCustomerOption[];
  areas: AreaChoice[];
  unifiedPricePerLiter: number | null;
  defaultCoords: { lat: number; lng: number } | null;
  submitting: boolean;
  onClose: () => void;
  onQuickAddCustomer: () => void;
  onLocate: () => Promise<{ lat: number; lng: number } | null>;
  onSubmit: (payload: {
    customerId: number | null;
    customerClientEventId: string | null;
    customerName: string;
    areaId: number | null;
    areaName: string;
    requestedLiters: number;
    deliveryAddress: string;
    deliveryLat: number | null;
    deliveryLng: number | null;
    customerNotes: string;
  }) => Promise<void>;
}

export const DriverAddOrderModal: React.FC<AddOrderModalProps> = ({
  open,
  isOnline,
  customers,
  areas,
  unifiedPricePerLiter,
  defaultCoords,
  submitting,
  onClose,
  onQuickAddCustomer,
  onLocate,
  onSubmit,
}) => {
  const [search, setSearch] = useState('');
  const [selectedKey, setSelectedKey] = useState('');
  const [areaId, setAreaId] = useState('');
  const [areaName, setAreaName] = useState('');
  const [liters, setLiters] = useState('3000');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(defaultCoords);
  const [showMapPicker, setShowMapPicker] = useState(false);
  const [focusPoint, setFocusPoint] = useState<{ lat: number; lng: number; zoom?: number } | null>(
    null
  );
  const [locating, setLocating] = useState(false);

  const filteredCustomers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return customers.slice(0, 40);
    return customers
      .filter(
        (c) =>
          c.fullName.toLowerCase().includes(q) ||
          c.phone.toLowerCase().includes(q) ||
          (c.areaName || '').toLowerCase().includes(q)
      )
      .slice(0, 40);
  }, [customers, search]);

  const selectedCustomer = useMemo(() => {
    if (!selectedKey) return null;
    return (
      customers.find((c) => {
        const key = c.id !== null ? `id:${c.id}` : `offline:${c.clientEventId}`;
        return key === selectedKey;
      }) || null
    );
  }, [customers, selectedKey]);

  if (!open) return null;

  const handleSelectCustomer = (c: DriverCustomerOption) => {
    const key = c.id !== null ? `id:${c.id}` : `offline:${c.clientEventId}`;
    setSelectedKey(key);
    setAreaId(c.areaId ? String(c.areaId) : '');
    setAreaName(c.areaName || '');
    setAddress(c.detailedAddress || '');
    if (c.tankCapacityLiters) {
      setLiters(String(c.tankCapacityLiters));
    }
    if (c.latitude !== null && c.longitude !== null) {
      setCoords({ lat: c.latitude, lng: c.longitude });
      setFocusPoint({ lat: c.latitude, lng: c.longitude, zoom: 15 });
    }
  };

  const handleCaptureGps = async () => {
    setLocating(true);
    const fix = await onLocate();
    if (fix) {
      setCoords(fix);
      setFocusPoint({ lat: fix.lat, lng: fix.lng, zoom: 16 });
    }
    setLocating(false);
  };

  const litersNum = Math.round(Number(liters) || 0);
  const estTotal =
    unifiedPricePerLiter && litersNum > 0
      ? Number((litersNum * unifiedPricePerLiter).toFixed(2))
      : null;

  const activeCoords =
    coords ||
    (selectedCustomer?.latitude && selectedCustomer?.longitude
      ? { lat: selectedCustomer.latitude, lng: selectedCustomer.longitude }
      : defaultCoords);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCustomer) return;
    await onSubmit({
      customerId: selectedCustomer.id,
      customerClientEventId: selectedCustomer.clientEventId ?? null,
      customerName: selectedCustomer.fullName,
      areaId: areaId ? Number(areaId) : null,
      areaName: areaName.trim(),
      requestedLiters: litersNum,
      deliveryAddress: address.trim() || selectedCustomer.detailedAddress || 'عنوان العميل',
      deliveryLat: activeCoords?.lat ?? null,
      deliveryLng: activeCoords?.lng ?? null,
      customerNotes: notes.trim(),
    });
    setSelectedKey('');
    setSearch('');
    setAreaId('');
    setAreaName('');
    setLiters('3000');
    setAddress('');
    setNotes('');
    setShowMapPicker(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-xs p-3 sm:p-4 overflow-y-auto"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[92vh] overflow-y-auto rounded-2xl bg-white p-5 border border-slate-200 shadow-2xl space-y-4 my-auto"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center">
              <ClipboardPlus className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">تسجيل طلب مياه جديد</h3>
              <p className="text-[11px] text-slate-500">
                {isOnline
                  ? 'يُحسب السعر تلقائياً من تسعيرة المصنع المعتمدة'
                  : 'وضع عدم الاتصال — يُحفظ محلياً ويُرفع فور عودة الإنترنت'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Customer Search & Picker */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-slate-700">اختر العميل *</label>
            <button
              type="button"
              onClick={onQuickAddCustomer}
              className="text-xs font-semibold text-sky-700 hover:underline cursor-pointer"
            >
              + إضافة عميل جديد
            </button>
          </div>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ابحث باسم العميل أو رقم الجوال..."
              className="w-full rounded-lg border border-slate-300 pr-9 pl-3 py-2 text-sm"
            />
          </div>
          <div className="max-h-36 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
            {filteredCustomers.length === 0 ? (
              <div className="p-3 text-center text-xs text-slate-500">
                لا يوجد عميل مطابق — اضغط «+ إضافة عميل جديد»
              </div>
            ) : (
              filteredCustomers.map((c) => {
                const key = c.id !== null ? `id:${c.id}` : `offline:${c.clientEventId}`;
                const active = key === selectedKey;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handleSelectCustomer(c)}
                    className={`w-full px-3 py-2 text-right flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer ${
                      active ? 'bg-sky-50 text-sky-900 font-bold' : 'hover:bg-slate-50 text-slate-800'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="truncate">
                        {c.fullName}{' '}
                        {c.isOfflinePending && (
                          <span className="text-[10px] text-amber-700 font-medium">(محلي)</span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {c.areaName || 'بدون منطقة'} · {c.phone}
                      </div>
                    </div>
                    <span className="text-[11px] text-slate-500 font-mono-num shrink-0">
                      {formatLiters(c.tankCapacityLiters)}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">المنطقة *</label>
          <AreaCombobox
            areas={areas}
            selectedAreaId={areaId}
            typedAreaName={areaName}
            onChange={(val) => {
              setAreaId(val.areaId);
              setAreaName(val.areaName);
            }}
            required
            showPrice={false}
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            الكمية المطلوبة (لتر) *
          </label>
          <div className="flex gap-1.5 mb-2">
            {[1000, 2000, 3000, 6000].map((qty) => (
              <button
                key={qty}
                type="button"
                onClick={() => setLiters(String(qty))}
                className={`flex-1 rounded-lg border py-1.5 text-xs font-semibold font-mono-num cursor-pointer ${
                  liters === String(qty)
                    ? 'border-sky-600 bg-sky-50 text-sky-800'
                    : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                {qty.toLocaleString('en-US')}
              </button>
            ))}
          </div>
          <input
            type="number"
            min={100}
            max={100000}
            step={100}
            required
            value={liters}
            onChange={(e) => setLiters(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num"
          />
          {estTotal !== null && (
            <div className="text-xs text-emerald-700 font-semibold mt-1 tabular-nums">
              الإجمالي التقديري بالسعر الموحد: {formatYER(estTotal)}
            </div>
          )}
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="عنوان التوصيل"
              className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <button
              type="button"
              disabled={locating}
              onClick={handleCaptureGps}
              title="التقاط موقع GPS الحالي"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer shrink-0"
            >
              <LocateFixed className="w-4 h-4 text-sky-700" />
              GPS
            </button>
            <button
              type="button"
              onClick={() => setShowMapPicker((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg border px-3 py-2 text-xs font-semibold cursor-pointer shrink-0 ${
                showMapPicker
                  ? 'border-sky-600 bg-sky-50 text-sky-800'
                  : 'border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <MapPin className="w-4 h-4" />
              خريطة
            </button>
          </div>

          {showMapPicker && (
            <MiyahMap
              center={activeCoords || FACTORY_COORDS}
              focusPoint={focusPoint}
              zoom={14}
              heightClass="h-44"
              selectable
              selectedPoint={activeCoords}
              selectedPinKind="customer_requested"
              onSelectPoint={(pt) => setCoords(pt)}
              showFactoryPin
            />
          )}
        </div>

        <div>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="ملاحظات على الطلب (اختياري)"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
          >
            إلغاء
          </button>
          <button
            type="submit"
            disabled={submitting || !selectedCustomer || litersNum < 100}
            className="rounded-lg bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? 'جاري الإرسال...' : isOnline ? 'تأكيد الطلب' : 'حفظ محلياً للمزامنة'}
          </button>
        </div>
      </form>
    </div>
  );
};
