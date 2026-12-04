import React, { useEffect, useState } from 'react';
import { Eye, EyeOff, KeyRound, ShieldCheck, Truck, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';

export type StaffModalTab = 'driver' | 'admin';

interface HiddenStaffPortalModalProps {
  open: boolean;
  initialTab: StaffModalTab;
  onClose: () => void;
  onEnterAdminMode: () => void;
  onEnterDriverMode: () => void;
  onRequestAdminLogin: () => Promise<void>;
}

export const HiddenStaffPortalModal: React.FC<HiddenStaffPortalModalProps> = ({
  open,
  initialTab,
  onClose,
  onEnterAdminMode,
  onEnterDriverMode,
  onRequestAdminLogin,
}) => {
  const { me, signInAsDriver, logout, error } = useAuth();
  const [tab, setTab] = useState<StaffModalTab>(initialTab);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [localMsg, setLocalMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setLocalMsg(null);
    }
  }, [open, initialTab]);

  if (!open) return null;

  const isAdmin = me?.profile.role === 'admin';

  const handleDriverSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) return;
    setSubmitting(true);
    setLocalMsg(null);
    const ok = await signInAsDriver(username, password);
    setSubmitting(false);
    if (ok) {
      setUsername('');
      setPassword('');
      onClose();
    }
  };

  const handleAdminSignIn = async () => {
    setSubmitting(true);
    setLocalMsg(null);
    try {
      if (me && !isAdmin) {
        await logout();
      }
      await onRequestAdminLogin();
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">بوابة الكادر (السائق / المدير)</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              التبديل بين وضع السائق ووضع مدير المصنع
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            aria-label="إغلاق"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Switcher Tabs */}
        <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl">
          <button
            type="button"
            onClick={() => setTab('driver')}
            className={`py-2 px-3 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
              tab === 'driver'
                ? 'bg-white text-sky-800 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Truck className="w-3.5 h-3.5" />
            وضع السائق
          </button>
          <button
            type="button"
            onClick={() => setTab('admin')}
            className={`py-2 px-3 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
              tab === 'admin'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            وضع المدير
          </button>
        </div>

        {(error || localMsg) && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
            {localMsg || error}
          </div>
        )}

        {tab === 'driver' ? (
          <div className="space-y-4">
            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  onEnterDriverMode();
                  onClose();
                }}
                className="w-full rounded-xl border border-sky-200 bg-sky-50 py-2.5 px-4 text-xs font-bold text-sky-900 hover:bg-sky-100 transition-colors cursor-pointer"
              >
                معاينة واجهة السائق بحساب المدير الحالي
              </button>
            )}

            <form onSubmit={handleDriverSubmit} className="space-y-3">
              <p className="text-xs text-slate-500 flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-sky-700 shrink-0" />
                أدخل اسم المستخدم وكلمة المرور الخاصة بحساب السائق.
              </p>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  اسم المستخدم
                </label>
                <input
                  type="text"
                  required
                  dir="ltr"
                  autoComplete="username"
                  placeholder="driver1"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-mono-num text-left focus:outline-none focus:border-sky-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">كلمة المرور</label>
                <div className="relative">
                  <input
                    type={showPwd ? 'text' : 'password'}
                    required
                    dir="ltr"
                    autoComplete="current-password"
                    placeholder="••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 pr-3 pl-10 py-2.5 text-sm font-mono-num text-left focus:outline-none focus:border-sky-600"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPwd((s) => !s)}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                    aria-label="إظهار أو إخفاء كلمة المرور"
                  >
                    {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-xl bg-sky-700 py-3 text-sm font-bold text-white hover:bg-sky-800 disabled:opacity-50 cursor-pointer"
              >
                {submitting ? 'جاري الدخول...' : 'دخول حساب السائق'}
              </button>
            </form>
          </div>
        ) : (
          <div className="space-y-4">
            {isAdmin ? (
              <>
                <p className="text-xs text-slate-600">
                  أنت مسجّل الدخول حالياً بحساب المدير ({me?.profile.email}).
                </p>
                <button
                  type="button"
                  onClick={() => {
                    onEnterAdminMode();
                    onClose();
                  }}
                  className="w-full rounded-xl bg-slate-900 py-3 text-sm font-bold text-white hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  فتح لوحة تحكم المدير
                </button>
              </>
            ) : (
              <>
                <p className="text-xs text-slate-600 leading-relaxed">
                  الدخول إلى لوحة تحكم المدير متاح فقط لحسابات الإدارة المصرح لها على الخادم.
                  {me && ' سيتم تسجيل الخروج من حساب الزبون الحالي لاختيار حساب المدير.'}
                </p>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleAdminSignIn}
                  className="w-full rounded-xl bg-slate-900 py-3 text-sm font-bold text-white hover:bg-slate-800 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {submitting ? 'جاري التحقق...' : 'تسجيل الدخول كمدير (Google)'}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
