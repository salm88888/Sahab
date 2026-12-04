import React, { useCallback, useEffect, useState } from 'react';
import { Edit2, Eye, EyeOff, KeyRound, MailPlus, Plus, Trash2, UserCheck } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { formatDateOnly, formatLiters, ROLE_LABELS } from '../../lib/constants.ts';

interface DriverRow {
  id: number;
  profileId: number | null;
  profileEmail: string | null;
  username: string | null;
  hasPasswordAccount: boolean;
  fullName: string;
  phone: string;
  licenseNumber: string | null;
  isActive: boolean;
  tripCount: number;
  totalDeliveredLiters: number;
}

interface ProfileRow {
  id: number;
  email: string;
  fullName: string;
  phone: string | null;
  role: 'admin' | 'driver' | 'customer';
  isActive: boolean;
  createdAt: string;
}

export const AdminDriversUsersSection: React.FC = () => {
  const [drivers, setDrivers] = useState<DriverRow[]>([]);
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [showDriverModal, setShowDriverModal] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [driverForm, setDriverForm] = useState({
    fullName: '',
    phone: '',
    licenseNumber: '',
    username: '',
    password: '',
  });

  // Reset / Set credentials modal for existing driver
  const [credModal, setCredModal] = useState<DriverRow | null>(null);
  const [credForm, setCredForm] = useState({ username: '', password: '' });
  const [showCredPassword, setShowCredPassword] = useState(false);

  // Edit / Delete Driver modals
  const [editDriverModal, setEditDriverModal] = useState<DriverRow | null>(null);
  const [editDriverForm, setEditDriverForm] = useState({
    fullName: '',
    phone: '',
    licenseNumber: '',
    isActive: true,
  });
  const [deleteDriverModal, setDeleteDriverModal] = useState<DriverRow | null>(null);

  // Quick Approve Admin by Email
  const [quickAdminEmail, setQuickAdminEmail] = useState('');

  const [submitting, setSubmitting] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [drv, prof] = await Promise.all([
        apiRequest<DriverRow[]>('/admin/drivers'),
        apiRequest<ProfileRow[]>('/admin/profiles'),
      ]);
      setDrivers(drv);
      setProfiles(prof);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات السائقين والمستخدمين');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleSaveEditDriver = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editDriverModal) return;
    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await apiRequest(`/admin/drivers/${editDriverModal.id}`, {
        method: 'PUT',
        body: {
          fullName: editDriverForm.fullName,
          phone: editDriverForm.phone,
          licenseNumber: editDriverForm.licenseNumber,
          isActive: editDriverForm.isActive,
        },
      });
      setEditDriverModal(null);
      setSuccessMsg(`تم تحديث بيانات السائق «${editDriverForm.fullName}» بنجاح`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تعديل بيانات السائق');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteDriver = async () => {
    if (!deleteDriverModal) return;
    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await apiRequest(`/admin/drivers/${deleteDriverModal.id}`, {
        method: 'DELETE',
      });
      setSuccessMsg(`تم حذف السائق «${deleteDriverModal.fullName}» وإلغاء حسابه بنجاح`);
      setDeleteDriverModal(null);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف السائق');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickApproveAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = quickAdminEmail.trim().toLowerCase();
    if (!cleaned) return;
    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await apiRequest<{ message: string }>('/admin/admins/approve-email', {
        method: 'POST',
        body: { email: cleaned },
      });
      setQuickAdminEmail('');
      setSuccessMsg(res.message);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر اعتماد المدير الجديد');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddDriver = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const created = await apiRequest<{ fullName: string; username: string | null }>(
        '/admin/drivers',
        {
          method: 'POST',
          body: {
            fullName: driverForm.fullName,
            phone: driverForm.phone,
            licenseNumber: driverForm.licenseNumber,
            username: driverForm.username.trim(),
            password: driverForm.password,
          },
        }
      );
      setShowDriverModal(false);
      setDriverForm({
        fullName: '',
        phone: '',
        licenseNumber: '',
        username: '',
        password: '',
      });
      setShowPassword(false);
      setSuccessMsg(
        created.username
          ? `تم فتح حساب السائق «${created.fullName}» بنجاح. يمكن للسائق الدخول مباشرة باسم المستخدم: ${created.username}`
          : `تم إضافة السائق «${created.fullName}» بنجاح.`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إضافة السائق');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!credModal) return;
    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await apiRequest<{ username: string }>(
        `/admin/drivers/${credModal.id}/credentials`,
        {
          method: 'PATCH',
          body: {
            username: credForm.username.trim(),
            password: credForm.password,
          },
        }
      );
      setSuccessMsg(
        `تم تحديث بيانات دخول السائق «${credModal.fullName}» (اسم المستخدم: ${res.username}).`
      );
      setCredModal(null);
      setCredForm({ username: '', password: '' });
      setShowCredPassword(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحديث بيانات دخول السائق');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleDriverActive = async (d: DriverRow) => {
    setError(null);
    try {
      await apiRequest(`/admin/drivers/${d.id}`, {
        method: 'PUT',
        body: { isActive: !d.isActive },
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحديث حالة السائق');
    }
  };

  const handleUpdateRole = async (profileId: number, role: string, isActive: boolean) => {
    setError(null);
    try {
      await apiRequest(`/admin/profiles/${profileId}/role`, {
        method: 'PATCH',
        body: { role, isActive },
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تعديل صلاحية المستخدم');
    }
  };

  return (
    <div className="space-y-8">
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

      {/* Drivers Table */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-slate-900">إدارة السائقين وحسابات الدخول</h2>
            <p className="text-sm text-slate-500 mt-0.5">
              يفتح المدير حساب السائق ويعين اسم المستخدم وكلمة المرور ليدخل السائق حسابه مباشرة
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setShowDriverModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            إضافة سائق وفتح حساب
          </button>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">اسم السائق</th>
                  <th className="py-3 px-4">الهاتف</th>
                  <th className="py-3 px-4">اسم المستخدم للدخول</th>
                  <th className="py-3 px-4">الرحلات / اللترات</th>
                  <th className="py-3 px-4">الحالة</th>
                  <th className="py-3 px-4">إجراءات الحساب</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {loading ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-500">
                      جاري التحميل...
                    </td>
                  </tr>
                ) : drivers.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-500">
                      لم يتم إضافة سائقين بعد. اضغط على «إضافة سائق وفتح حساب» لإنشاء حساب سائق.
                    </td>
                  </tr>
                ) : (
                  drivers.map((d) => (
                    <tr key={d.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900">{d.fullName}</div>
                        {d.licenseNumber && (
                          <div className="text-xs text-slate-500">رخصة: {d.licenseNumber}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono-num text-slate-700 whitespace-nowrap">
                        {d.phone}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        {d.username ? (
                          <span
                            dir="ltr"
                            className="inline-block rounded-md bg-sky-50 border border-sky-200 px-2.5 py-0.5 text-xs font-mono-num font-semibold text-sky-900"
                          >
                            {d.username}
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400">
                            {d.profileEmail || 'لم يتم تعيين اسم مستخدم بعد'}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 tabular-nums whitespace-nowrap">
                        <div className="font-medium text-slate-900">{d.tripCount} رحلة</div>
                        <div className="text-xs text-sky-800 font-semibold">
                          {formatLiters(d.totalDeliveredLiters)}
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleToggleDriverActive(d)}
                          className={`text-xs font-semibold hover:underline cursor-pointer ${
                            d.isActive ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {d.isActive ? 'نشط' : 'موقوف'}
                        </button>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setCredModal(d);
                              setCredForm({ username: d.username || '', password: '' });
                              setShowCredPassword(false);
                            }}
                            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            <KeyRound className="w-3.5 h-3.5 text-sky-700" />
                            {d.hasPasswordAccount ? 'تغيير كلمة المرور' : 'تعيين دخول'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditDriverModal(d);
                              setEditDriverForm({
                                fullName: d.fullName,
                                phone: d.phone,
                                licenseNumber: d.licenseNumber || '',
                                isActive: d.isActive,
                              });
                            }}
                            title="تعديل بيانات السائق"
                            className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-100 cursor-pointer"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteDriverModal(d)}
                            title="حذف السائق"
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
      </section>

      {/* System Users & RBAC Permissions */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <UserCheck className="w-5 h-5 text-sky-700" />
            <h3 className="text-lg font-bold text-slate-900">المستخدمون والصلاحيات (RBAC)</h3>
          </div>
        </div>

        {/* Quick Approve New Admin by Email */}
        <form
          onSubmit={handleQuickApproveAdmin}
          className="rounded-xl border border-sky-200 bg-sky-50/50 p-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
        >
          <div className="text-xs font-bold text-sky-950 shrink-0">
            اعتماد مدير جديد بكامل الصلاحيات:
          </div>
          <input
            type="email"
            required
            dir="ltr"
            value={quickAdminEmail}
            onChange={(e) => setQuickAdminEmail(e.target.value)}
            placeholder="new.admin@gmail.com"
            className="flex-1 rounded-lg border border-sky-200 bg-white px-3 py-2 text-sm text-left focus:border-sky-600 focus:outline-none"
          />
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-xs font-bold text-white hover:bg-sky-800 disabled:opacity-50 cursor-pointer shrink-0"
          >
            <MailPlus className="w-4 h-4" />
            اعتماد كمدير
          </button>
        </form>

        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">الاسم</th>
                  <th className="py-3 px-4">البريد / الحساب</th>
                  <th className="py-3 px-4">الدور الحالي</th>
                  <th className="py-3 px-4">تاريخ التسجيل</th>
                  <th className="py-3 px-4">حالة الحساب</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {profiles.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 font-medium text-slate-900">{p.fullName}</td>
                    <td className="py-3 px-4 text-xs font-mono-num text-slate-600">{p.email}</td>
                    <td className="py-3 px-4">
                      <select
                        value={p.role}
                        onChange={(e) => handleUpdateRole(p.id, e.target.value, p.isActive)}
                        className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-800"
                      >
                        {(['admin', 'driver', 'customer'] as const).map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABELS[r]}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-500">
                      {formatDateOnly(p.createdAt)}
                    </td>
                    <td className="py-3 px-4">
                      <button
                        type="button"
                        onClick={() => handleUpdateRole(p.id, p.role, !p.isActive)}
                        className={`text-xs font-semibold hover:underline cursor-pointer ${
                          p.isActive ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {p.isActive ? 'نشط (اضغط للتعطيل)' : 'معطّل (اضغط للتفعيل)'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Add Driver + Open Account Modal */}
      {showDriverModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <form
            onSubmit={handleAddDriver}
            className="w-full max-w-md rounded-xl bg-white p-6 border border-slate-200 shadow-xl space-y-4 my-8"
          >
            <div>
              <h3 className="text-base font-bold text-slate-900">إضافة سائق وفتح حساب دخول</h3>
              <p className="text-xs text-slate-500 mt-1">
                بعد إنشاء الحساب، يقوم السائق فقط بإدخال اسم المستخدم وكلمة المرور في شاشة تسجيل
                الدخول للوصول لمهامه.
              </p>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">اسم السائق</label>
              <input
                type="text"
                required
                placeholder="مثال: علي محمد الجلال"
                value={driverForm.fullName}
                onChange={(e) => setDriverForm({ ...driverForm, fullName: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">رقم الهاتف</label>
                <input
                  type="tel"
                  required
                  placeholder="77xxxxxxx"
                  value={driverForm.phone}
                  onChange={(e) => setDriverForm({ ...driverForm, phone: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  رقم الرخصة (اختياري)
                </label>
                <input
                  type="text"
                  value={driverForm.licenseNumber}
                  onChange={(e) =>
                    setDriverForm({ ...driverForm, licenseNumber: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="rounded-lg border border-sky-200 bg-sky-50/70 p-3.5 space-y-3">
              <div className="text-xs font-bold text-sky-900 flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-sky-700" />
                بيانات دخول السائق
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  اسم المستخدم (بدون مسافات)
                </label>
                <input
                  type="text"
                  required
                  minLength={3}
                  maxLength={40}
                  dir="ltr"
                  placeholder="driver1"
                  value={driverForm.username}
                  onChange={(e) => setDriverForm({ ...driverForm, username: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono-num text-left"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  كلمة المرور (4 أحرف أو أرقام على الأقل)
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={4}
                    dir="ltr"
                    placeholder="••••••"
                    value={driverForm.password}
                    onChange={(e) => setDriverForm({ ...driverForm, password: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 bg-white pr-3 pl-10 py-2 text-sm font-mono-num text-left"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((s) => !s)}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                    aria-label="إظهار أو إخفاء كلمة المرور"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowDriverModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 disabled:opacity-50 cursor-pointer"
              >
                {submitting ? 'جاري الإنشاء...' : 'فتح حساب السائق'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Update / Reset Driver Credentials Modal */}
      {credModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleSaveCredentials}
            className="w-full max-w-md rounded-xl bg-white p-6 border border-slate-200 shadow-xl space-y-4"
          >
            <div>
              <h3 className="text-base font-bold text-slate-900">
                بيانات دخول السائق: {credModal.fullName}
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                تغيير كلمة المرور يوقف أي جلسات سابقة للسائق فوراً ويتطلب منه الدخول بكلمة المرور
                الجديدة.
              </p>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">اسم المستخدم</label>
              <input
                type="text"
                required
                minLength={3}
                maxLength={40}
                dir="ltr"
                value={credForm.username}
                onChange={(e) => setCredForm({ ...credForm, username: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num text-left"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {credModal.hasPasswordAccount
                  ? 'كلمة المرور الجديدة (اتركها فارغة للإبقاء على الحالية)'
                  : 'كلمة المرور الجديدة'}
              </label>
              <div className="relative">
                <input
                  type={showCredPassword ? 'text' : 'password'}
                  required={!credModal.hasPasswordAccount}
                  minLength={credForm.password ? 4 : undefined}
                  dir="ltr"
                  placeholder="••••••"
                  value={credForm.password}
                  onChange={(e) => setCredForm({ ...credForm, password: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 pr-3 pl-10 py-2 text-sm font-mono-num text-left"
                />
                <button
                  type="button"
                  onClick={() => setShowCredPassword((s) => !s)}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  aria-label="إظهار أو إخفاء كلمة المرور"
                >
                  {showCredPassword ? (
                    <EyeOff className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCredModal(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 disabled:opacity-50 cursor-pointer"
              >
                {submitting ? 'جاري الحفظ...' : 'حفظ بيانات الدخول'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Driver Modal */}
      {editDriverModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          onClick={() => !submitting && setEditDriverModal(null)}
        >
          <form
            onSubmit={handleSaveEditDriver}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-xl bg-white p-6 border border-slate-200 shadow-xl space-y-4"
          >
            <h3 className="text-base font-bold text-slate-900">
              تعديل بيانات السائق: {editDriverModal.fullName}
            </h3>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">اسم السائق</label>
              <input
                type="text"
                required
                value={editDriverForm.fullName}
                onChange={(e) =>
                  setEditDriverForm({ ...editDriverForm, fullName: e.target.value })
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">رقم الهاتف</label>
              <input
                type="tel"
                required
                value={editDriverForm.phone}
                onChange={(e) => setEditDriverForm({ ...editDriverForm, phone: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">رقم الرخصة</label>
              <input
                type="text"
                value={editDriverForm.licenseNumber}
                onChange={(e) =>
                  setEditDriverForm({ ...editDriverForm, licenseNumber: e.target.value })
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={editDriverForm.isActive}
                onChange={(e) =>
                  setEditDriverForm({ ...editDriverForm, isActive: e.target.checked })
                }
              />
              <span>حساب السائق نشط</span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setEditDriverModal(null)}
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

      {/* Delete Driver Confirmation Modal */}
      {deleteDriverModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          onClick={() => !submitting && setDeleteDriverModal(null)}
        >
          <div
            className="w-full max-w-md rounded-xl bg-white p-6 border border-rose-200 shadow-xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-bold text-rose-900">
              تأكيد حذف السائق: {deleteDriverModal.fullName}
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              سيتم حذف السائق وبيانات دخوله وفك ارتباطه بالوايت، مع حذف الرحلات ومسارات GPS المرتبطة به ({deleteDriverModal.tripCount} رحلة). لا يمكن التراجع عن هذه العملية.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setDeleteDriverModal(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleDeleteDriver}
                className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
              >
                {submitting ? 'جاري الحذف...' : 'تأكيد حذف السائق'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
