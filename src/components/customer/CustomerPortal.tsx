import React, { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  Clock,
  Droplets,
  History,
  Home,
  LogOut,
  MapPin,
  RotateCcw,
  User,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { useNotifications } from '../../context/NotificationToastContext.tsx';
import { apiRequest } from '../../lib/api.ts';
import {
  BRAND_ASSETS,
  FACTORY_COORDS,
  formatDateOnly,
  formatDateTime,
  formatLiters,
  formatYER,
  ORDER_STATUS_META,
} from '../../lib/constants.ts';
import { MiyahMap } from '../maps/MiyahMap.tsx';
import { AreaCombobox } from '../shared/AreaCombobox.tsx';
import { PWAInstallButton } from '../shared/PWAInstallButton.tsx';

interface AreaOption {
  id: number;
  name: string;
  currentPricePerLiter: number | null;
}

interface CustomerOrder {
  id: number;
  orderNumber: string;
  areaId: number;
  areaName: string;
  requestedLiters: number;
  deliveredLiters: number;
  remainingLiters: number;
  pricePerLiter: number;
  totalAmount: number;
  paidAmount: number;
  deliveryAddress: string;
  deliveryLat: number | null;
  deliveryLng: number | null;
  customerNotes: string | null;
  rejectionReason: string | null;
  status: string;
  createdAt: string;
}

type CustomerTab = 'home' | 'order' | 'history' | 'profile';

export const CustomerPortal: React.FC<{
  onOpenHiddenStaff?: (tab: 'driver' | 'admin') => void;
}> = ({ onOpenHiddenStaff }) => {
  const { me, logout, refreshMe } = useAuth();
  const { pushToast } = useNotifications();
  const [logoTapCount, setLogoTapCount] = useState(0);
  const [lastLogoTapAt, setLastLogoTapAt] = useState(0);
  const [tab, setTab] = useState<CustomerTab>(me?.customer ? 'home' : 'profile');
  const [areas, setAreas] = useState<AreaOption[]>([]);
  const [orders, setOrders] = useState<CustomerOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Profile & Tank Form
  const [profileForm, setProfileForm] = useState({
    fullName: me?.customer?.fullName || me?.profile.fullName || '',
    phone: me?.customer?.phone || me?.profile.phone || '',
    areaId: me?.customer?.areaId ? String(me.customer.areaId) : '',
    areaName: '',
    detailedAddress: me?.customer?.detailedAddress || '',
    latitude: me?.customer?.latitude ?? FACTORY_COORDS.lat,
    longitude: me?.customer?.longitude ?? FACTORY_COORDS.lng,
    hasCoords: me?.customer?.latitude !== null && me?.customer?.latitude !== undefined,
    tankCapacityLiters: String(me?.customer?.tankCapacityLiters || 3000),
    manualTankLevelPercent:
      me?.customer?.manualTankLevelPercent !== null &&
      me?.customer?.manualTankLevelPercent !== undefined
        ? String(me.customer.manualTankLevelPercent)
        : '',
    reminderIntervalDays:
      me?.customer?.reminderIntervalDays !== null &&
      me?.customer?.reminderIntervalDays !== undefined
        ? String(me.customer.reminderIntervalDays)
        : '7',
  });

  // New Order Form + Authoritative Quote
  const [orderForm, setOrderForm] = useState({
    requestedLiters: String(me?.customer?.tankCapacityLiters || 3000),
    areaId: me?.customer?.areaId ? String(me.customer.areaId) : '',
    areaName: '',
    deliveryAddress: me?.customer?.detailedAddress || '',
    latitude: me?.customer?.latitude ?? FACTORY_COORDS.lat,
    longitude: me?.customer?.longitude ?? FACTORY_COORDS.lng,
    customerNotes: '',
  });
  const [quote, setQuote] = useState<{
    requestedLiters: number;
    pricePerLiter: number;
    totalAmount: number;
    paymentMethod: string;
  } | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [savingArea, setSavingArea] = useState(false);
  const [pendingRequestId, setPendingRequestId] = useState(() => `cust-${Date.now()}`);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [areaList, ordList] = await Promise.all([
        apiRequest<AreaOption[]>('/areas'),
        apiRequest<CustomerOrder[]>('/orders'),
      ]);
      setAreas(areaList);
      setOrders(ordList);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل البيانات');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (me?.customer) {
      setProfileForm({
        fullName: me.customer.fullName,
        phone: me.customer.phone,
        areaId: me.customer.areaId ? String(me.customer.areaId) : '',
        areaName: '',
        detailedAddress: me.customer.detailedAddress || '',
        latitude: me.customer.latitude ?? FACTORY_COORDS.lat,
        longitude: me.customer.longitude ?? FACTORY_COORDS.lng,
        hasCoords: me.customer.latitude !== null,
        tankCapacityLiters: String(me.customer.tankCapacityLiters),
        manualTankLevelPercent:
          me.customer.manualTankLevelPercent !== null
            ? String(me.customer.manualTankLevelPercent)
            : '',
        reminderIntervalDays:
          me.customer.reminderIntervalDays !== null
            ? String(me.customer.reminderIntervalDays)
            : '',
      });
      setOrderForm((prev) => ({
        ...prev,
        areaId: prev.areaId || (me.customer?.areaId ? String(me.customer.areaId) : ''),
        deliveryAddress: prev.deliveryAddress || me.customer?.detailedAddress || '',
        latitude: me.customer?.latitude ?? prev.latitude,
        longitude: me.customer?.longitude ?? prev.longitude,
      }));
    }
  }, [me?.customer]);

  // Fetch authoritative server quote whenever quantity or area changes
  useEffect(() => {
    if (tab !== 'order') return;
    const liters = Number(orderForm.requestedLiters);
    const trimmedName = orderForm.areaName.trim();
    if ((!orderForm.areaId && !trimmedName) || !liters || liters < 100) {
      setQuote(null);
      setQuoteError(null);
      return;
    }
    const qs = new URLSearchParams({
      liters: String(liters),
    });
    if (orderForm.areaId) qs.set('areaId', orderForm.areaId);
    if (trimmedName) qs.set('areaName', trimmedName);

    apiRequest<{
      requestedLiters: number;
      pricePerLiter: number;
      totalAmount: number;
      paymentMethod: string;
    }>(`/orders/quote?${qs.toString()}`)
      .then((q) => {
        setQuote(q);
        setQuoteError(null);
      })
      .catch((err) => {
        setQuote(null);
        setQuoteError(err instanceof Error ? err.message : 'تعذر حساب السعر');
      });
  }, [tab, orderForm.areaId, orderForm.areaName, orderForm.requestedLiters]);

  const handleSaveNewOrderArea = async () => {
    const trimmed = orderForm.areaName.trim();
    if (!trimmed) return;
    setSavingArea(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const saved = await apiRequest<{ id: number; name: string }>('/areas/ensure', {
        method: 'POST',
        body: { name: trimmed },
      });
      await loadData();
      setOrderForm((prev) => ({ ...prev, areaId: String(saved.id), areaName: saved.name }));
      setSuccessMsg(
        `تم حفظ المنطقة «${saved.name}» في القائمة وإشعار إدارة المصنع لتحديد سعر اللتر لها.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ اسم المنطقة');
    } finally {
      setSavingArea(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await apiRequest('/me/customer-profile', {
        method: 'PUT',
        body: {
          fullName: profileForm.fullName,
          phone: profileForm.phone,
          areaId: profileForm.areaId ? Number(profileForm.areaId) : undefined,
          areaName: profileForm.areaName.trim() || undefined,
          detailedAddress: profileForm.detailedAddress,
          latitude: profileForm.hasCoords ? profileForm.latitude : null,
          longitude: profileForm.hasCoords ? profileForm.longitude : null,
          tankCapacityLiters: Number(profileForm.tankCapacityLiters),
          manualTankLevelPercent:
            profileForm.manualTankLevelPercent !== ''
              ? Number(profileForm.manualTankLevelPercent)
              : null,
          reminderIntervalDays:
            profileForm.reminderIntervalDays !== ''
              ? Number(profileForm.reminderIntervalDays)
              : null,
        },
      });
      await Promise.all([refreshMe(), loadData()]);
      setSuccessMsg('تم حفظ بياناتك والمنطقة وموقع المنزل وإعدادات الخزان بنجاح');
      pushToast({
        title: 'تم حفظ بياناتك بنجاح',
        body: 'تم تحديث موقع المنزل وإعدادات الخزان بنجاح.',
        kind: 'success',
      });
      setTab('home');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ البيانات');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLocateMe = (target: 'profile' | 'order') => {
    if (!('geolocation' in navigator)) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(7));
        const lng = Number(pos.coords.longitude.toFixed(7));
        if (target === 'profile') {
          setProfileForm((p) => ({ ...p, latitude: lat, longitude: lng, hasCoords: true }));
        } else {
          setOrderForm((p) => ({ ...p, latitude: lat, longitude: lng }));
        }
      },
      () => setError('تعذر الحصول على الموقع الحالي، يمكنك تحديده مباشرة بالنقر على الخريطة')
    );
  };

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quote) return;
    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await apiRequest('/orders', {
        method: 'POST',
        body: {
          areaId: orderForm.areaId ? Number(orderForm.areaId) : undefined,
          areaName: orderForm.areaName.trim() || undefined,
          requestedLiters: Number(orderForm.requestedLiters),
          deliveryAddress: orderForm.deliveryAddress,
          deliveryLat: orderForm.latitude,
          deliveryLng: orderForm.longitude,
          customerNotes: orderForm.customerNotes,
          clientRequestId: pendingRequestId,
        },
      });
      setPendingRequestId(`cust-${Date.now()}`);
      setSuccessMsg('تم إرسال طلب المياه بنجاح! يمكنك متابعة حالته خطوة بخطوة.');
      pushToast({
        title: 'تم استلام طلب المياه',
        body: 'تم إرسال طلبك للمصنع بنجاح وستصلك إشعارات فورية عند تحديث حالته.',
        kind: 'order',
      });
      await loadData();
      setTab('home');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال الطلب');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReorder = (prev: CustomerOrder) => {
    setOrderForm({
      requestedLiters: String(prev.requestedLiters),
      areaId: String(prev.areaId),
      areaName: prev.areaName || '',
      deliveryAddress: prev.deliveryAddress,
      latitude: prev.deliveryLat ?? me?.customer?.latitude ?? FACTORY_COORDS.lat,
      longitude: prev.deliveryLng ?? me?.customer?.longitude ?? FACTORY_COORDS.lng,
      customerNotes: prev.customerNotes || '',
    });
    setPendingRequestId(`cust-reord-${Date.now()}`);
    setTab('order');
  };

  const latestOrder = orders[0] || null;
  const activeOrder =
    orders.find((o) =>
      ['new', 'under_review', 'approved', 'assigned', 'in_transit', 'partially_delivered'].includes(
        o.status
      )
    ) || null;

  const trackingSteps = [
    { key: 'new', label: 'طلب جديد' },
    { key: 'approved', label: 'تمت الموافقة' },
    { key: 'assigned', label: 'تخصيص الوايت' },
    { key: 'in_transit', label: 'في الطريق' },
    { key: 'delivered', label: 'تم التسليم' },
  ];

  return (
    <div className="min-h-screen bg-slate-50 pb-24">
      {/* Header */}
      <header className="sticky top-0 z-30 h-14 bg-white border-b border-slate-200 px-4 flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => {
            const now = Date.now();
            const nextCount = now - lastLogoTapAt < 2500 ? logoTapCount + 1 : 1;
            setLastLogoTapAt(now);
            if (nextCount >= 5) {
              setLogoTapCount(0);
              onOpenHiddenStaff?.('admin');
            } else {
              setLogoTapCount(nextCount);
            }
          }}
          className="flex items-center gap-2.5 min-w-0 text-right select-none cursor-default"
        >
          <img
            src={BRAND_ASSETS.logo}
            alt="مياه السحاب"
            referrerPolicy="no-referrer"
            className="w-8 h-8 rounded-lg object-cover shrink-0"
          />
          <div className="min-w-0">
            <div className="text-sm font-bold text-slate-900 truncate">مياه السحاب</div>
          </div>
        </button>
        <div className="flex items-center gap-2 shrink-0">
          <PWAInstallButton compact />
          <button
            type="button"
            onClick={logout}
            className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"
            aria-label="تسجيل الخروج"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      <main className="max-w-xl mx-auto px-4 py-5 space-y-5">
        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            {error}
          </div>
        )}
        {successMsg && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
            {successMsg}
          </div>
        )}

        {/* HOME TAB — Clean, effortless, zero factory ads */}
        {tab === 'home' && (
          <div className="space-y-5">
            {/* Simple Greeting & Instant Order Action */}
            <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
              <div>
                <h1 className="text-lg font-bold text-slate-900">
                  مرحباً، {me?.customer?.fullName || me?.profile.fullName}
                </h1>
                <p className="text-xs text-slate-500 mt-0.5">
                  اختر الكمية وتابع وصول الطلب بكل سهولة
                </p>
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    if (!me?.customer) {
                      setTab('profile');
                    } else {
                      setPendingRequestId(`cust-${Date.now()}`);
                      setTab('order');
                    }
                  }}
                  className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-sky-700 px-5 py-3.5 text-sm font-bold text-white hover:bg-sky-800 transition-colors cursor-pointer"
                >
                  <Droplets className="w-4 h-4" />
                  طلب مياه
                </button>
                {latestOrder && (
                  <button
                    type="button"
                    onClick={() => handleReorder(latestOrder)}
                    className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3.5 text-sm font-semibold text-slate-800 hover:bg-slate-100 transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4 text-sky-700" />
                    إعادة آخر طلب
                  </button>
                )}
              </div>
            </div>

            {/* Active Order Live Tracker */}
            {activeOrder && (
              <div className="rounded-2xl border border-sky-200 bg-white p-5 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs text-slate-500">طلبك الحالي</div>
                    <div className="text-base font-bold text-slate-900 mt-0.5 tabular-nums">
                      {formatLiters(activeOrder.requestedLiters)} · #{activeOrder.orderNumber}
                    </div>
                  </div>
                  <div className="text-left">
                    <span
                      className={`text-xs font-bold ${
                        ORDER_STATUS_META[activeOrder.status]?.textClass || 'text-sky-700'
                      }`}
                    >
                      {ORDER_STATUS_META[activeOrder.status]?.label || activeOrder.status}
                    </span>
                    <div className="text-xs text-slate-600 mt-0.5 tabular-nums">
                      {formatYER(activeOrder.totalAmount)}
                    </div>
                  </div>
                </div>

                {/* Progress Steps */}
                <div className="grid grid-cols-5 gap-1.5 pt-1">
                  {trackingSteps.map((st, idx) => {
                    const currentStep = ORDER_STATUS_META[activeOrder.status]?.step ?? 1;
                    const stepThresholds = [1, 3, 4, 5, 7];
                    const done = currentStep >= stepThresholds[idx];
                    return (
                      <div key={st.key} className="text-center">
                        <div
                          className={`h-1.5 rounded-full ${
                            done ? 'bg-sky-700' : 'bg-slate-200'
                          }`}
                        />
                        <div
                          className={`text-[10px] mt-1.5 font-medium ${
                            done ? 'text-sky-900' : 'text-slate-400'
                          }`}
                        >
                          {st.label}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Clean Tank & Refill Reminder Summary */}
            <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900">خزاني والتذكير</h2>
                <button
                  type="button"
                  onClick={() => setTab('profile')}
                  className="text-xs font-semibold text-sky-700 hover:underline cursor-pointer"
                >
                  تعديل
                </button>
              </div>
              <div className="grid grid-cols-3 gap-3 divide-x divide-x-reverse divide-slate-100 text-center">
                <div>
                  <div className="text-[11px] text-slate-500">سعة الخزان</div>
                  <div className="text-sm font-bold text-slate-900 mt-0.5 tabular-nums">
                    {formatLiters(me?.customer?.tankCapacityLiters || 3000)}
                  </div>
                </div>
                <div className="pr-2">
                  <div className="text-[11px] text-slate-500">آخر تعبئة</div>
                  <div className="text-sm font-bold text-slate-900 mt-0.5">
                    {formatDateOnly(me?.customer?.lastFillDate)}
                  </div>
                </div>
                <div className="pr-2">
                  <div className="text-[11px] text-slate-500 inline-flex items-center justify-center gap-1">
                    <Bell className="w-3 h-3 text-sky-700" />
                    التذكير
                  </div>
                  <div className="text-sm font-bold text-sky-800 mt-0.5">
                    {formatDateOnly(me?.customer?.nextReminderDate)}
                  </div>
                </div>
              </div>
              {me?.customer?.manualTankLevelPercent !== null &&
                me?.customer?.manualTankLevelPercent !== undefined && (
                  <div className="pt-3 border-t border-slate-100">
                    <div className="flex justify-between text-xs text-slate-600 mb-1.5">
                      <span>مستوى الخزان</span>
                      <span className="font-bold tabular-nums">
                        {me.customer.manualTankLevelPercent}%
                      </span>
                    </div>
                    <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-sky-600 rounded-full"
                        style={{ width: `${me.customer.manualTankLevelPercent}%` }}
                      />
                    </div>
                  </div>
                )}
            </div>
          </div>
        )}

        {/* NEW ORDER TAB */}
        {tab === 'order' && (
          <form
            onSubmit={handleSubmitOrder}
            className="rounded-xl border border-slate-200 bg-white p-5 space-y-5"
          >
            <div>
              <h2 className="text-lg font-bold text-slate-900">إنشاء طلب مياه جديد</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                يظهر لك السعر النهائي المعتمد بالريال اليمني (شامل التوصيل) قبل إرسال الطلب
              </p>
            </div>

            {!me?.customer && (
              <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900">
                يرجى استكمال بيانات حسابك وعنوان المنزل في تبويب «حسابي» أولاً.
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-2">
                اختر الكمية المطلوبة (لتر)
              </label>
              <div className="grid grid-cols-4 gap-2 mb-2.5">
                {[1000, 2000, 3000, 6000].map((qty) => (
                  <button
                    key={qty}
                    type="button"
                    onClick={() => setOrderForm({ ...orderForm, requestedLiters: String(qty) })}
                    className={`rounded-lg py-2.5 text-xs font-bold border transition-colors cursor-pointer tabular-nums ${
                      orderForm.requestedLiters === String(qty)
                        ? 'bg-sky-700 text-white border-sky-700'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {qty.toLocaleString('en-US')} لتر
                  </button>
                ))}
              </div>
              <input
                type="number"
                min={100}
                step={100}
                required
                value={orderForm.requestedLiters}
                onChange={(e) => setOrderForm({ ...orderForm, requestedLiters: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-mono-num"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">المنطقة</label>
                <AreaCombobox
                  areas={areas}
                  selectedAreaId={orderForm.areaId}
                  typedAreaName={orderForm.areaName}
                  required
                  showPrice
                  allowNew
                  placeholder="اكتب اسم المنطقة أو اختر من القائمة..."
                  inputClassName="py-2.5"
                  onChange={({ areaId, areaName }) =>
                    setOrderForm({ ...orderForm, areaId, areaName })
                  }
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  عنوان التوصيل
                </label>
                <input
                  type="text"
                  required
                  value={orderForm.deliveryAddress}
                  onChange={(e) => setOrderForm({ ...orderForm, deliveryAddress: e.target.value })}
                  placeholder="الحي / المعلم القريب..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-medium text-slate-700 inline-flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-sky-700" />
                  موقع المنزل على الخريطة
                </span>
                <button
                  type="button"
                  onClick={() => handleLocateMe('order')}
                  className="text-xs font-semibold text-sky-700 hover:underline cursor-pointer"
                >
                  تحديد موقعي الحالي
                </button>
              </div>
              <MiyahMap
                center={{ lat: orderForm.latitude, lng: orderForm.longitude }}
                heightClass="h-52"
                selectable
                selectedPoint={{ lat: orderForm.latitude, lng: orderForm.longitude }}
                selectedPinKind="customer_requested"
                onSelectPoint={(pt) =>
                  setOrderForm({ ...orderForm, latitude: pt.lat, longitude: pt.lng })
                }
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                ملاحظات إضافية (اختياري)
              </label>
              <input
                type="text"
                value={orderForm.customerNotes}
                onChange={(e) => setOrderForm({ ...orderForm, customerNotes: e.target.value })}
                placeholder="مثال: الاتصال قبل الوصول بعشر دقائق..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm"
              />
            </div>

            {/* Final Price Breakdown BEFORE Confirmation (Section 7 Mandatory) */}
            {quoteError && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900 space-y-2">
                <div>{quoteError}</div>
                {!orderForm.areaId && orderForm.areaName.trim() && (
                  <button
                    type="button"
                    disabled={savingArea}
                    onClick={handleSaveNewOrderArea}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50 cursor-pointer"
                  >
                    {savingArea
                      ? 'جاري حفظ المنطقة...'
                      : `حفظ «${orderForm.areaName.trim()}» في القائمة وإشعار المدير`}
                  </button>
                )}
              </div>
            )}
            {quote && (
              <div className="rounded-xl border border-sky-200 bg-sky-50 p-4 space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-slate-600">الكمية المطلوبة:</span>
                  <span className="font-bold text-slate-900 tabular-nums">
                    {formatLiters(quote.requestedLiters)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">سعر اللتر المعتمد (شامل التوصيل):</span>
                  <span className="font-bold text-slate-900 tabular-nums">
                    {formatYER(quote.pricePerLiter)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">طريقة الدفع:</span>
                  <span className="font-semibold text-slate-800">{quote.paymentMethod}</span>
                </div>
                <div className="flex justify-between pt-2 border-t border-sky-200 text-base">
                  <span className="font-bold text-slate-900">الإجمالي بالريال اليمني:</span>
                  <span className="font-bold text-sky-900 tabular-nums">
                    {formatYER(quote.totalAmount)}
                  </span>
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !quote || !me?.customer}
              className="w-full rounded-xl bg-sky-700 py-3.5 text-sm font-bold text-white hover:bg-sky-800 disabled:opacity-50 cursor-pointer"
            >
              {submitting ? 'جاري إرسال الطلب...' : 'تأكيد وإرسال الطلب'}
            </button>
          </form>
        )}

        {/* HISTORY TAB */}
        {tab === 'history' && (
          <div className="space-y-3">
            <h2 className="text-lg font-bold text-slate-900">سجل الطلبات والمدفوعات</h2>
            {loading ? (
              <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                جاري التحميل...
              </div>
            ) : orders.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                لا توجد طلبات سابقة بعد.
              </div>
            ) : (
              orders.map((ord) => {
                const meta = ORDER_STATUS_META[ord.status] || {
                  label: ord.status,
                  textClass: 'text-slate-700',
                };
                return (
                  <div
                    key={ord.id}
                    className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-num text-xs font-bold text-slate-900">
                        #{ord.orderNumber}
                      </span>
                      <span className={`text-xs font-bold ${meta.textClass}`}>{meta.label}</span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs tabular-nums">
                      <div>
                        <span className="text-slate-500">الكمية:</span>{' '}
                        <strong className="text-slate-900">
                          {formatLiters(ord.requestedLiters)}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-500">سعر اللتر:</span>{' '}
                        <strong className="text-slate-900">{formatYER(ord.pricePerLiter)}</strong>
                      </div>
                      <div>
                        <span className="text-slate-500">الإجمالي:</span>{' '}
                        <strong className="text-sky-800">{formatYER(ord.totalAmount)}</strong>
                      </div>
                      <div>
                        <span className="text-slate-500">المدفوع:</span>{' '}
                        <strong className="text-emerald-700">{formatYER(ord.paidAmount)}</strong>
                      </div>
                    </div>
                    <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                      <span className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {formatDateTime(ord.createdAt)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleReorder(ord)}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-sky-700 hover:underline cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        إعادة الطلب
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* PROFILE & TANK SETTINGS TAB */}
        {tab === 'profile' && (
          <form
            onSubmit={handleSaveProfile}
            className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
          >
            <div>
              <h2 className="text-lg font-bold text-slate-900">بيانات الحساب والعنوان والخزان</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                حدّث بياناتك وموقع منزلك وسعة الخزان لضمان دقة التوصيل
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">الاسم الكامل</label>
                <input
                  type="text"
                  required
                  value={profileForm.fullName}
                  onChange={(e) => setProfileForm({ ...profileForm, fullName: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">رقم الهاتف</label>
                <input
                  type="tel"
                  required
                  value={profileForm.phone}
                  onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-mono-num"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">المنطقة</label>
                <AreaCombobox
                  areas={areas}
                  selectedAreaId={profileForm.areaId}
                  typedAreaName={profileForm.areaName}
                  required
                  showPrice
                  allowNew
                  placeholder="اكتب منطقتك أو اختر من المناطق السابقة..."
                  inputClassName="py-2.5"
                  onChange={({ areaId, areaName }) =>
                    setProfileForm({ ...profileForm, areaId, areaName })
                  }
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  سعة الخزان باللتر
                </label>
                <input
                  type="number"
                  min={500}
                  step={500}
                  required
                  value={profileForm.tankCapacityLiters}
                  onChange={(e) =>
                    setProfileForm({ ...profileForm, tankCapacityLiters: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-mono-num"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                العنوان التفصيلي
              </label>
              <input
                type="text"
                required
                value={profileForm.detailedAddress}
                onChange={(e) =>
                  setProfileForm({ ...profileForm, detailedAddress: e.target.value })
                }
                placeholder="القرية / الحارة / أقرب معلم..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-medium text-slate-700">موقع المنزل على الخريطة</span>
                <button
                  type="button"
                  onClick={() => handleLocateMe('profile')}
                  className="text-xs font-semibold text-sky-700 hover:underline cursor-pointer"
                >
                  التقاط موقعي الحالي
                </button>
              </div>
              <MiyahMap
                center={{ lat: profileForm.latitude, lng: profileForm.longitude }}
                heightClass="h-52"
                selectable
                selectedPoint={
                  profileForm.hasCoords
                    ? { lat: profileForm.latitude, lng: profileForm.longitude }
                    : null
                }
                onSelectPoint={(pt) =>
                  setProfileForm({
                    ...profileForm,
                    latitude: pt.lat,
                    longitude: pt.lng,
                    hasCoords: true,
                  })
                }
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  مستوى الخزان الحالي (%) — إدخال يدوي اختياري
                </label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  placeholder="مثال: 40"
                  value={profileForm.manualTankLevelPercent}
                  onChange={(e) =>
                    setProfileForm({ ...profileForm, manualTankLevelPercent: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-mono-num"
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  ملاحظة: يتم إدخال النسبة يدوياً من قبلك لعدم وجود حساس قياس تلقائي.
                </p>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  تذكير طلب المياه كل (عدد الأيام)
                </label>
                <input
                  type="number"
                  min={1}
                  max={90}
                  placeholder="مثال: 7"
                  value={profileForm.reminderIntervalDays}
                  onChange={(e) =>
                    setProfileForm({ ...profileForm, reminderIntervalDays: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-mono-num"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-xl bg-sky-700 py-3 text-sm font-bold text-white hover:bg-sky-800 disabled:opacity-50 cursor-pointer"
            >
              {submitting ? 'جاري الحفظ...' : 'حفظ البيانات'}
            </button>
          </form>
        )}

        {/* Discreet hidden triggers at bottom of customer view for Driver & Manager modes */}
        {onOpenHiddenStaff && (
          <div className="pt-3 pb-2 flex items-center justify-center gap-3 text-[11px] text-slate-400">
            <span>مياه السحاب</span>
            <span className="inline-flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onOpenHiddenStaff('driver')}
                aria-label="التحويل إلى وضع السائق"
                title="وضع السائق"
                className="w-2.5 h-2.5 rounded-full bg-slate-300 opacity-20 hover:opacity-80 focus:opacity-80 transition-opacity cursor-pointer"
              />
              <button
                type="button"
                onClick={() => onOpenHiddenStaff('admin')}
                aria-label="التحويل إلى وضع المدير"
                title="وضع المدير"
                className="w-2.5 h-2.5 rounded-full bg-slate-400 opacity-20 hover:opacity-80 focus:opacity-80 transition-opacity cursor-pointer"
              />
            </span>
          </div>
        )}
      </main>

      {/* Bottom Mobile Navigation Bar */}
      <nav className="fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 grid grid-cols-4 h-16">
        {[
          { id: 'home' as CustomerTab, label: 'الرئيسية', icon: <Home className="w-5 h-5" /> },
          { id: 'order' as CustomerTab, label: 'طلب مياه', icon: <Droplets className="w-5 h-5" /> },
          { id: 'history' as CustomerTab, label: 'السجل', icon: <History className="w-5 h-5" /> },
          { id: 'profile' as CustomerTab, label: 'حسابي', icon: <User className="w-5 h-5" /> },
        ].map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
                active ? 'text-sky-700' : 'text-slate-500'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
};
