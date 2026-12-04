import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  KeyRound,
  LocateFixed,
  MailPlus,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { apiRequest } from '../../lib/api.ts';
import { MiyahMap } from '../maps/MiyahMap.tsx';

interface AdminUserRow {
  id: number;
  email: string;
  fullName: string;
  phone: string | null;
  role: string;
  isActive: boolean;
  createdAt: string;
}

interface AdminsResponse {
  admins: AdminUserRow[];
  preapprovedEmails: string[];
}

interface FactoryFundamentals {
  nameAr: string;
  nameEn: string;
  location: string;
  latitude: number;
  longitude: number;
  contactPhone: string;
  currency: string;
  currencyLabel: string;
  paymentMethod: string;
  defaultTankCapacityLiters: number;
  dieselLitersPer100Km: number;
}

interface FundamentalsResponse {
  fundamentals: FactoryFundamentals;
  unifiedPricePerLiter: number;
  resetPinStatus: {
    configured: boolean;
    source: 'env' | 'db' | 'none';
  };
}

export const AdminSettingsSection: React.FC<{ onDataChanged?: () => void }> = ({
  onDataChanged,
}) => {
  const { me, refreshMe } = useAuth();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // 1. Admins by email state
  const [admins, setAdmins] = useState<AdminUserRow[]>([]);
  const [preapprovedEmails, setPreapprovedEmails] = useState<string[]>([]);
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [approvingAdmin, setApprovingAdmin] = useState(false);

  // 2. Fundamentals state
  const [form, setForm] = useState<FactoryFundamentals & { unifiedPricePerLiter: string }>({
    nameAr: 'مصنع مياه السحاب',
    nameEn: 'MIYAH AL SAHAB',
    location: 'حصون آل جلال، مديرية الوادي، محافظة مأرب، اليمن',
    latitude: 15.4698503,
    longitude: 45.3636536,
    contactPhone: '',
    currency: 'YER',
    currencyLabel: 'ريال يمني',
    paymentMethod: 'نقداً عند استلام المياه',
    defaultTankCapacityLiters: 5000,
    dieselLitersPer100Km: 28,
    unifiedPricePerLiter: '2.50',
  });
  const [savingFundamentals, setSavingFundamentals] = useState(false);
  const [showMapPicker, setShowMapPicker] = useState(false);

  // 3. Security PIN & Full DB Reset state
  const [pinStatus, setPinStatus] = useState<{
    configured: boolean;
    source: 'env' | 'db' | 'none';
  }>({ configured: false, source: 'none' });
  const [setupPin, setSetupPin] = useState('');
  const [setupPinConfirm, setSetupPinConfirm] = useState('');
  const [savingPin, setSavingPin] = useState(false);

  const [showChangePin, setShowChangePin] = useState(false);
  const [currentPin, setCurrentPin] = useState('');
  const [nextPin, setNextPin] = useState('');
  const [nextPinConfirm, setNextPinConfirm] = useState('');

  const [resetPin, setResetPin] = useState('');
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [includeDrivers, setIncludeDrivers] = useState(false);
  const [includeTankers, setIncludeTankers] = useState(false);
  const [includeAreas, setIncludeAreas] = useState(false);
  const [showFinalResetModal, setShowFinalResetModal] = useState(false);
  const [resettingDb, setResettingDb] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [adminsRes, settingsRes] = await Promise.all([
        apiRequest<AdminsResponse>('/admin/admins'),
        apiRequest<FundamentalsResponse>('/admin/settings/fundamentals'),
      ]);
      setAdmins(adminsRes.admins);
      setPreapprovedEmails(adminsRes.preapprovedEmails);
      setForm({
        ...settingsRes.fundamentals,
        unifiedPricePerLiter: String(settingsRes.unifiedPricePerLiter ?? 2.5),
      });
      setPinStatus(settingsRes.resetPinStatus);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل إعدادات النظام');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const showNotice = (msg: string) => {
    setSuccessMsg(msg);
    setError(null);
  };

  // --- Approve new admin by email ---
  const handleApproveAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newAdminEmail.trim().toLowerCase();
    if (!cleaned) return;
    setApprovingAdmin(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await apiRequest<{ message: string }>('/admin/admins/approve-email', {
        method: 'POST',
        body: { email: cleaned },
      });
      setNewAdminEmail('');
      showNotice(res.message);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر اعتماد البريد الإلكتروني');
    } finally {
      setApprovingAdmin(false);
    }
  };

  const handleRemovePreapproved = async (email: string) => {
    setError(null);
    setSuccessMsg(null);
    try {
      await apiRequest('/admin/admins/preapproved', {
        method: 'DELETE',
        body: { email },
      });
      showNotice(`تمت إزالة ${email} من قائمة الاعتماد المسبق`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إزالة البريد');
    }
  };

  // --- Save factory fundamentals ---
  const handleSaveFundamentals = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingFundamentals(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await apiRequest('/admin/settings/fundamentals', {
        method: 'PUT',
        body: {
          nameAr: form.nameAr,
          nameEn: form.nameEn,
          location: form.location,
          latitude: Number(form.latitude),
          longitude: Number(form.longitude),
          contactPhone: form.contactPhone,
          currency: form.currency,
          currencyLabel: form.currencyLabel,
          paymentMethod: form.paymentMethod,
          defaultTankCapacityLiters: Number(form.defaultTankCapacityLiters),
          dieselLitersPer100Km: Number(form.dieselLitersPer100Km),
          unifiedPricePerLiter: Number(form.unifiedPricePerLiter),
        },
      });
      await refreshMe();
      onDataChanged?.();
      showNotice('تم حفظ جميع أساسيات المصنع وتحديثها في التطبيق بنجاح');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ أساسيات المصنع');
    } finally {
      setSavingFundamentals(false);
    }
  };

  const handleCaptureFactoryGps = () => {
    if (!navigator.geolocation) {
      setError('المتصفح لا يدعم تحديد الموقع الجغرافي');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setForm((prev) => ({
          ...prev,
          latitude: Number(pos.coords.latitude.toFixed(7)),
          longitude: Number(pos.coords.longitude.toFixed(7)),
        }));
        showNotice('تم التقاط إحداثيات موقع المصنع الحالية — اضغط «حفظ الأساسيات» للاعتماد');
      },
      () => {
        setError('تعذر الوصول إلى GPS. يرجى السماح بصلاحية الموقع أو التحديد على الخريطة.');
      },
      { enableHighAccuracy: true, timeout: 12000 }
    );
  };

  // --- Security PIN setup / change ---
  const handleSetupPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (setupPin.trim().length < 4) {
      setError('يجب أن يتكون رمز الأمان من 4 أحرف أو أرقام على الأقل');
      return;
    }
    if (setupPin !== setupPinConfirm) {
      setError('تأكيد رمز الأمان غير متطابق');
      return;
    }
    setSavingPin(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await apiRequest<{ configured: boolean; source: 'db' }>(
        '/admin/settings/reset-pin/setup',
        {
          method: 'POST',
          body: { pin: setupPin },
        }
      );
      setPinStatus(res);
      setSetupPin('');
      setSetupPinConfirm('');
      showNotice('تم حفظ رمز الأمان السري بنجاح. احتفظ به في مكان آمن.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إعداد رمز الأمان');
    } finally {
      setSavingPin(false);
    }
  };

  const handleChangePin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (nextPin.trim().length < 4) {
      setError('رمز الأمان الجديد يجب أن يتكون من 4 أحرف أو أرقام على الأقل');
      return;
    }
    if (nextPin !== nextPinConfirm) {
      setError('تأكيد رمز الأمان الجديد غير متطابق');
      return;
    }
    setSavingPin(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await apiRequest('/admin/settings/reset-pin', {
        method: 'PUT',
        body: { currentPin, newPin: nextPin },
      });
      setCurrentPin('');
      setNextPin('');
      setNextPinConfirm('');
      setShowChangePin(false);
      showNotice('تم تحديث رمز الأمان بنجاح');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تغيير رمز الأمان');
    } finally {
      setSavingPin(false);
    }
  };

  // --- Full DB Reset ---
  const handleOpenResetConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    if (!resetPin.trim()) {
      setError('يرجى إدخال رمز الأمان السري أولاً');
      return;
    }
    if (resetConfirmText.trim() !== 'تصفير') {
      setError('يرجى كتابة كلمة «تصفير» في حقل التأكيد');
      return;
    }
    setShowFinalResetModal(true);
  };

  const executeDatabaseReset = async () => {
    setResettingDb(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await apiRequest<{ message: string }>('/admin/database/reset', {
        method: 'POST',
        body: {
          pin: resetPin,
          confirmText: resetConfirmText.trim(),
          includeDrivers,
          includeTankers,
          includeAreas,
        },
      });
      setShowFinalResetModal(false);
      setResetPin('');
      setResetConfirmText('');
      setIncludeDrivers(false);
      setIncludeTankers(false);
      setIncludeAreas(false);
      showNotice(res.message);
      onDataChanged?.();
      await loadAll();
    } catch (err) {
      setShowFinalResetModal(false);
      setError(err instanceof Error ? err.message : 'تعذر تنفيذ تصفير قاعدة البيانات');
    } finally {
      setResettingDb(false);
    }
  };

  if (loading) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
        جاري تحميل الإعدادات والصلاحيات...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">
            الإعدادات الأساسية واعتماد المدراء وتصفير البيانات
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            إدارة صلاحيات المدراء الكاملة، تعديل بيانات المصنع الأساسية، وحماية تصفير قاعدة البيانات برمز أمان
          </p>
        </div>
        <button
          type="button"
          onClick={loadAll}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          تحديث
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700">
          {error}
        </div>
      )}

      {successMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* ==================== SECTION 1: APPROVE FULL-PRIVILEGE ADMIN BY EMAIL ==================== */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-lg bg-sky-50 border border-sky-200 flex items-center justify-center text-sky-700 shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-slate-900">
              اعتماد مدير جديد بكامل الصلاحيات عبر البريد الإلكتروني
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              أضف إيميل جوجل للمدير الجديد. إذا كان مسجلاً مسبقاً ستُفعّل صلاحياته فوراً، وإذا لم يسجل بعد فسيحصل على صلاحيات المدير الكاملة تلقائياً عند أول دخول له.
            </p>
          </div>
        </div>

        <form onSubmit={handleApproveAdmin} className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="email"
            required
            dir="ltr"
            value={newAdminEmail}
            onChange={(e) => setNewAdminEmail(e.target.value)}
            placeholder="example@gmail.com"
            className="flex-1 rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-left focus:border-sky-600 focus:outline-none"
          />
          <button
            type="submit"
            disabled={approvingAdmin}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-sky-700 px-4 py-2.5 text-xs font-bold text-white hover:bg-sky-800 disabled:opacity-50 cursor-pointer shrink-0"
          >
            <MailPlus className="w-4 h-4" />
            {approvingAdmin ? 'جاري الاعتماد...' : 'اعتماد كمدير بكامل الصلاحيات'}
          </button>
        </form>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2">
          <div className="rounded-lg border border-slate-200 p-3.5 space-y-2.5">
            <div className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
              <UserCheck className="w-4 h-4 text-emerald-600" />
              المدراء النشطون حالياً ({admins.length})
            </div>
            <div className="divide-y divide-slate-100">
              {admins.map((a) => (
                <div key={a.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 truncate">{a.fullName}</div>
                    <div className="text-slate-500 truncate" dir="ltr">
                      {a.email}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {a.id === me?.profile.id && (
                      <span className="rounded bg-sky-100 px-2 py-0.5 text-[10px] font-bold text-sky-800">
                        حسابك
                      </span>
                    )}
                    <span
                      className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                        a.isActive
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-slate-200 text-slate-600'
                      }`}
                    >
                      {a.isActive ? 'مدير كامل' : 'معطّل'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 p-3.5 space-y-2.5">
            <div className="text-xs font-bold text-slate-800">
              قائمة الإيميلات المعتمدة مسبقاً ({preapprovedEmails.length})
            </div>
            {preapprovedEmails.length === 0 ? (
              <div className="text-xs text-slate-500 py-3">
                لا توجد إيميلات إضافية في قائمة الاعتماد المسبق حالياً.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {preapprovedEmails.map((email) => (
                  <div
                    key={email}
                    className="py-2 flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="font-medium text-slate-800 truncate" dir="ltr">
                      {email}
                    </span>
                    {email !== 'salemjalaal1@gmail.com' && (
                      <button
                        type="button"
                        onClick={() => handleRemovePreapproved(email)}
                        className="inline-flex items-center gap-1 rounded border border-red-200 bg-red-50 px-2 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-100 cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3 h-3" />
                        إزالة
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ==================== SECTION 2: EDIT ALL FACTORY FUNDAMENTALS ==================== */}
      <form
        onSubmit={handleSaveFundamentals}
        className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
      >
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-700 shrink-0">
            <Building2 className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-slate-900">تعديل كل أساسيات المصنع والنظام</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              تعديل اسم المصنع، العنوان، موقع المصنع على الخريطة، رقم التواصل، السعر الموحد للتر، العملة، وطريقة الدفع
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              اسم المصنع (بالعربية)
            </label>
            <input
              type="text"
              required
              value={form.nameAr}
              onChange={(e) => setForm({ ...form, nameAr: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              اسم المصنع (بالإنجليزية)
            </label>
            <input
              type="text"
              required
              dir="ltr"
              value={form.nameEn}
              onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-left focus:border-sky-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              رقم التواصل / واتساب المصنع
            </label>
            <input
              type="tel"
              dir="ltr"
              value={form.contactPhone}
              onChange={(e) => setForm({ ...form, contactPhone: e.target.value })}
              placeholder="77XXXXXXX"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-left focus:border-sky-600 focus:outline-none"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              موقع وعنوان المصنع
            </label>
            <input
              type="text"
              required
              value={form.location}
              onChange={(e) => setForm({ ...form, location: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              السعر الموحد للتر ({form.currencyLabel})
            </label>
            <input
              type="number"
              step="0.01"
              min="0.01"
              required
              value={form.unifiedPricePerLiter}
              onChange={(e) => setForm({ ...form, unifiedPricePerLiter: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-sky-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              اسم العملة (للعرض)
            </label>
            <input
              type="text"
              required
              value={form.currencyLabel}
              onChange={(e) => setForm({ ...form, currencyLabel: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              رمز العملة الدولي
            </label>
            <input
              type="text"
              required
              dir="ltr"
              value={form.currency}
              onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-left focus:border-sky-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              السعة الافتراضية لخزان العميل (لتر)
            </label>
            <input
              type="number"
              min="500"
              max="100000"
              step="100"
              required
              value={form.defaultTankCapacityLiters}
              onChange={(e) =>
                setForm({
                  ...form,
                  defaultTankCapacityLiters: Number(e.target.value) || 5000,
                })
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-sky-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              معدل استهلاك الديزل (لتر / 100 كم)
            </label>
            <input
              type="number"
              min="5"
              max="150"
              step="0.5"
              required
              value={form.dieselLitersPer100Km}
              onChange={(e) =>
                setForm({
                  ...form,
                  dieselLitersPer100Km: Number(e.target.value) || 28,
                })
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-sky-600 focus:outline-none"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              طريقة الدفع المعتمدة
            </label>
            <input
              type="text"
              required
              value={form.paymentMethod}
              onChange={(e) => setForm({ ...form, paymentMethod: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              خط العرض للمصنع (Latitude)
            </label>
            <input
              type="number"
              step="0.0000001"
              required
              dir="ltr"
              value={form.latitude}
              onChange={(e) => setForm({ ...form, latitude: Number(e.target.value) })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-left tabular-nums focus:border-sky-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              خط الطول للمصنع (Longitude)
            </label>
            <input
              type="number"
              step="0.0000001"
              required
              dir="ltr"
              value={form.longitude}
              onChange={(e) => setForm({ ...form, longitude: Number(e.target.value) })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-left tabular-nums focus:border-sky-600 focus:outline-none"
            />
          </div>

          <div className="flex items-end gap-2">
            <button
              type="button"
              onClick={handleCaptureFactoryGps}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <LocateFixed className="w-4 h-4 text-sky-700" />
              موقعي الآن
            </button>
            <button
              type="button"
              onClick={() => setShowMapPicker((v) => !v)}
              className="flex-1 rounded-lg border border-sky-300 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-800 hover:bg-sky-100 cursor-pointer"
            >
              {showMapPicker ? 'إخفاء الخريطة' : 'تحديد بالخريطة'}
            </button>
          </div>
        </div>

        {showMapPicker && (
          <div className="rounded-xl border border-slate-200 overflow-hidden">
            <div className="bg-slate-50 px-3 py-2 text-[11px] text-slate-600 border-b border-slate-200">
              اضغط على الخريطة أو اسحب الدبوس لتحديث موقع المصنع بدقة
            </div>
            <MiyahMap
              heightClass="h-72"
              center={{ lat: Number(form.latitude) || 15.4698503, lng: Number(form.longitude) || 45.3636536 }}
              selectable
              selectedPoint={{
                lat: Number(form.latitude) || 15.4698503,
                lng: Number(form.longitude) || 45.3636536,
              }}
              onSelectPoint={(pt) =>
                setForm((prev) => ({
                  ...prev,
                  latitude: Number(pt.lat.toFixed(7)),
                  longitude: Number(pt.lng.toFixed(7)),
                }))
              }
            />
          </div>
        )}

        <div className="pt-2 flex justify-end">
          <button
            type="submit"
            disabled={savingFundamentals}
            className="inline-flex items-center gap-2 rounded-lg bg-sky-700 px-5 py-2.5 text-xs font-bold text-white hover:bg-sky-800 disabled:opacity-50 cursor-pointer"
          >
            <Save className="w-4 h-4" />
            {savingFundamentals ? 'جاري الحفظ...' : 'حفظ جميع الأساسيات'}
          </button>
        </div>
      </form>

      {/* ==================== SECTION 3: PIN-PROTECTED FULL DATABASE RESET ==================== */}
      <div className="rounded-xl border-2 border-red-200 bg-white p-5 space-y-5">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-lg bg-red-50 border border-red-200 flex items-center justify-center text-red-700 shrink-0">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-red-900">
                تصفير كل البيانات وحذف قاعدة البيانات (محمي برمز أمان)
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                منطقة حساسة للمدير فقط: تحذف البيانات التشغيلية بالكامل مع الحفاظ التام على حسابات المدراء وإعدادات المصنع.
              </p>
            </div>
          </div>

          {pinStatus.configured && pinStatus.source === 'db' && (
            <button
              type="button"
              onClick={() => setShowChangePin((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5" />
              {showChangePin ? 'إغلاق تغيير الرمز' : 'تغيير رمز الأمان'}
            </button>
          )}
        </div>

        {/* First-run Security PIN setup if not configured yet */}
        {!pinStatus.configured ? (
          <form
            onSubmit={handleSetupPin}
            className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-3"
          >
            <div className="flex items-center gap-2 text-xs font-bold text-amber-900">
              <KeyRound className="w-4 h-4" />
              إعداد رمز الأمان السري لأول مرة (مطلوب قبل السماح بتصفير قاعدة البيانات)
            </div>
            <p className="text-xs text-amber-800">
              لا يوجد رمز افتراضي في النظام لحماية بياناتك. أنشئ رمز أمان خاصاً بك (4 أرقام أو أحرف على الأقل) ليُطلب عند أي عملية تصفير.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="password"
                required
                minLength={4}
                maxLength={32}
                value={setupPin}
                onChange={(e) => setSetupPin(e.target.value)}
                placeholder="أدخل رمز الأمان الجديد"
                className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm focus:border-amber-600 focus:outline-none"
              />
              <input
                type="password"
                required
                minLength={4}
                maxLength={32}
                value={setupPinConfirm}
                onChange={(e) => setSetupPinConfirm(e.target.value)}
                placeholder="أعد إدخال رمز الأمان للتأكيد"
                className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm focus:border-amber-600 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={savingPin}
              className="inline-flex items-center gap-2 rounded-lg bg-amber-700 px-4 py-2 text-xs font-bold text-white hover:bg-amber-800 disabled:opacity-50 cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5" />
              {savingPin ? 'جاري الحفظ...' : 'اعتماد رمز الأمان'}
            </button>
          </form>
        ) : (
          <>
            {showChangePin && pinStatus.source === 'db' && (
              <form
                onSubmit={handleChangePin}
                className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3"
              >
                <div className="text-xs font-bold text-slate-800">تغيير رمز الأمان السري</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input
                    type="password"
                    required
                    value={currentPin}
                    onChange={(e) => setCurrentPin(e.target.value)}
                    placeholder="رمز الأمان الحالي"
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-sky-600 focus:outline-none"
                  />
                  <input
                    type="password"
                    required
                    minLength={4}
                    maxLength={32}
                    value={nextPin}
                    onChange={(e) => setNextPin(e.target.value)}
                    placeholder="رمز الأمان الجديد"
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-sky-600 focus:outline-none"
                  />
                  <input
                    type="password"
                    required
                    minLength={4}
                    maxLength={32}
                    value={nextPinConfirm}
                    onChange={(e) => setNextPinConfirm(e.target.value)}
                    placeholder="تأكيد الرمز الجديد"
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-sky-600 focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={savingPin}
                  className="rounded-lg bg-slate-800 px-4 py-2 text-xs font-bold text-white hover:bg-slate-900 disabled:opacity-50 cursor-pointer"
                >
                  {savingPin ? 'جاري التحديث...' : 'حفظ الرمز الجديد'}
                </button>
              </form>
            )}

            <form onSubmit={handleOpenResetConfirm} className="space-y-4">
              <div className="rounded-lg border border-red-200 bg-red-50/70 p-3.5 text-xs text-red-900 space-y-1.5">
                <div className="font-bold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  البيانات التي سيتم حذفها نهائياً عند التصفير:
                </div>
                <p className="text-red-800 leading-relaxed">
                  جميع العملاء، الطلبات، الرحلات، عمليات التسليم، المدفوعات، المصروفات، مسارات GPS، الأسعار الخاصة للعملاء، الإشعارات، وسجل التغييرات.
                </p>
                <p className="text-emerald-800 font-semibold">
                  يتم الاحتفاظ تلقائياً بحسابات المدراء، الإيميلات المعتمدة، وإعدادات المصنع الأساسية حتى لا تفقد صلاحية الدخول.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <label className="flex items-center gap-2 rounded-lg border border-slate-200 p-3 text-xs font-medium text-slate-700 cursor-pointer hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={includeDrivers}
                    onChange={(e) => setIncludeDrivers(e.target.checked)}
                    className="rounded border-slate-300 text-red-600 focus:ring-red-500"
                  />
                  <span>حذف السائقين وحساباتهم أيضاً</span>
                </label>

                <label className="flex items-center gap-2 rounded-lg border border-slate-200 p-3 text-xs font-medium text-slate-700 cursor-pointer hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={includeTankers}
                    onChange={(e) => setIncludeTankers(e.target.checked)}
                    className="rounded border-slate-300 text-red-600 focus:ring-red-500"
                  />
                  <span>حذف الوايتات أيضاً</span>
                </label>

                <label className="flex items-center gap-2 rounded-lg border border-slate-200 p-3 text-xs font-medium text-slate-700 cursor-pointer hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={includeAreas}
                    onChange={(e) => setIncludeAreas(e.target.checked)}
                    className="rounded border-slate-300 text-red-600 focus:ring-red-500"
                  />
                  <span>حذف المناطق وأسعارها أيضاً</span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    رمز الأمان السري
                  </label>
                  <input
                    type="password"
                    required
                    value={resetPin}
                    onChange={(e) => setResetPin(e.target.value)}
                    placeholder="أدخل رمز الأمان"
                    className="w-full rounded-lg border border-red-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    اكتب كلمة <span className="font-bold text-red-700">تصفير</span> للتأكيد
                  </label>
                  <input
                    type="text"
                    required
                    value={resetConfirmText}
                    onChange={(e) => setResetConfirmText(e.target.value)}
                    placeholder="تصفير"
                    className="w-full rounded-lg border border-red-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-red-700 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                  تصفير كل البيانات وحذف قاعدة البيانات
                </button>
              </div>
            </form>
          </>
        )}
      </div>

      {/* Final Confirmation Modal for DB Reset */}
      {showFinalResetModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !resettingDb && setShowFinalResetModal(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white border border-red-200 shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 text-red-700">
              <AlertTriangle className="w-6 h-6 shrink-0" />
              <h4 className="text-base font-bold">تأكيد نهائي — لا يمكن التراجع</h4>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              هل أنت متأكد تماماً من رغبتك في حذف وتصفير جميع البيانات التشغيلية في قاعدة البيانات؟ لن يمكن استعادة البيانات المحذوفة بعد التنفيذ.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={resettingDb}
                onClick={() => setShowFinalResetModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={resettingDb}
                onClick={executeDatabaseReset}
                className="rounded-lg bg-red-600 px-4 py-2 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer"
              >
                {resettingDb ? 'جاري التصفير...' : 'نعم، نفّذ التصفير الآن'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
