import React, { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Bell,
  BellRing,
  ClipboardList,
  LayoutDashboard,
  LogOut,
  MapPin,
  Menu,
  Navigation,
  Settings,
  Truck,
  Users,
  Volume2,
  VolumeX,
  Wallet,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { useNotifications } from '../../context/NotificationToastContext.tsx';
import { apiRequest } from '../../lib/api.ts';
import { BRAND_ASSETS, formatLiters, formatYER } from '../../lib/constants.ts';
import { PWAInstallButton } from '../shared/PWAInstallButton.tsx';
import { AdminOrdersSection } from './AdminOrdersSection.tsx';
import { AdminTripsTankersSection, TankerItem } from './AdminTripsTankersSection.tsx';
import { AdminGpsSection } from './AdminGpsSection.tsx';
import { AdminCustomersAreasSection } from './AdminCustomersAreasSection.tsx';
import { AdminDriversUsersSection } from './AdminDriversUsersSection.tsx';
import { AdminFinanceReportsSection } from './AdminFinanceReportsSection.tsx';
import { AdminSettingsSection } from './AdminSettingsSection.tsx';

type AdminTab =
  | 'overview'
  | 'orders'
  | 'trips'
  | 'gps'
  | 'customers'
  | 'areas'
  | 'drivers'
  | 'finance'
  | 'reports'
  | 'settings';

interface OverviewDaily {
  totalOrders: number;
  completedOrders: number;
  totalLitersDistributed: number;
  totalSales: number;
  totalCollected: number;
  totalRemaining: number;
  tripCount: number;
  totalExpenses: number;
}

interface NotificationRow {
  id: number;
  title: string;
  body: string;
  isRead: boolean;
  createdAt: string;
}

export const AdminPortal: React.FC<{
  onSwitchView?: (view: 'admin' | 'driver' | 'customer') => void;
}> = ({ onSwitchView }) => {
  const { me, logout, refreshMe } = useAuth();
  const { soundEnabled, toggleSound, browserPermission, requestBrowserPermission } =
    useNotifications();
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [todayStats, setTodayStats] = useState<OverviewDaily | null>(null);
  const [tankers, setTankers] = useState<TankerItem[]>([]);
  const [showNotif, setShowNotif] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationRow[]>([]);

  const loadOverview = useCallback(async () => {
    try {
      const today = new Date().toISOString().slice(0, 10);
      const [daily, tks] = await Promise.all([
        apiRequest<OverviewDaily>(`/admin/reports/daily?date=${today}`),
        apiRequest<TankerItem[]>('/admin/tankers'),
      ]);
      setTodayStats(daily);
      setTankers(tks);
    } catch {
      // Errors surfaced in dedicated modules
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const openNotifications = async () => {
    setShowNotif((prev) => !prev);
    if (!showNotif) {
      try {
        const list = await apiRequest<NotificationRow[]>('/notifications');
        setNotifications(list);
      } catch {
        // ignore
      }
    }
  };

  const markAllRead = async () => {
    await apiRequest('/notifications/read-all', { method: 'POST' });
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    await refreshMe();
  };

  const navItems: Array<{ id: AdminTab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'الرئيسية', icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'orders', label: 'الطلبات', icon: <ClipboardList className="w-4 h-4" /> },
    { id: 'trips', label: 'الرحلات والوايتات', icon: <Truck className="w-4 h-4" /> },
    { id: 'gps', label: 'تتبع GPS', icon: <Navigation className="w-4 h-4" /> },
    { id: 'customers', label: 'العملاء والأسعار', icon: <Users className="w-4 h-4" /> },
    { id: 'areas', label: 'المناطق والتسعير', icon: <MapPin className="w-4 h-4" /> },
    { id: 'drivers', label: 'السائقون والمستخدمون', icon: <Users className="w-4 h-4" /> },
    { id: 'finance', label: 'الحسابات والمصروفات', icon: <Wallet className="w-4 h-4" /> },
    { id: 'reports', label: 'التقارير', icon: <BarChart3 className="w-4 h-4" /> },
    { id: 'settings', label: 'الإعدادات والصلاحيات', icon: <Settings className="w-4 h-4" /> },
  ];

  const factoryNameAr = me?.factory?.nameAr || 'مصنع مياه السحاب';
  const factoryNameEn = me?.factory?.nameEn || 'MIYAH AL SAHAB';

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* Desktop Sidebar (RTL Right) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 border-l border-slate-200 bg-white no-print">
        <div className="p-5 border-b border-slate-100 flex items-center gap-3">
          <img
            src={BRAND_ASSETS.logo}
            alt="شعار مياه السحاب"
            referrerPolicy="no-referrer"
            className="w-10 h-10 rounded-xl object-cover border border-slate-200 shrink-0"
          />
          <div className="min-w-0">
            <div className="text-base font-bold text-slate-900 truncate">{factoryNameAr}</div>
            <div className="text-[11px] text-slate-500 truncate">{factoryNameEn}</div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-sm font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-sky-700 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {item.icon}
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Admin Portal Switcher for testing Driver & Customer apps */}
        {onSwitchView && (
          <div className="p-3 border-t border-slate-100 space-y-1.5">
            <div className="text-[11px] font-semibold text-slate-400 px-2">
              التبديل بين التطبيقات
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => onSwitchView('driver')}
                className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                تطبيق السائق
              </button>
              <button
                type="button"
                onClick={() => onSwitchView('customer')}
                className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                تطبيق الزبون
              </button>
            </div>
          </div>
        )}

        <div className="p-4 border-t border-slate-100">
          <div className="text-xs font-semibold text-slate-900 truncate">
            {me?.profile.fullName}
          </div>
          <div className="text-[11px] text-slate-500 truncate">{me?.profile.email}</div>
          <button
            type="button"
            onClick={logout}
            className="mt-3 w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            تسجيل الخروج
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 h-14 bg-white border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between gap-4 no-print">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="فتح قائمة الأقسام"
              className="lg:hidden inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 shrink-0 cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <img
              src={BRAND_ASSETS.logo}
              alt="مياه السحاب"
              referrerPolicy="no-referrer"
              className="w-8 h-8 rounded-lg object-cover lg:hidden shrink-0"
            />
            <span className="text-sm font-bold text-slate-900 truncate">
              {navItems.find((n) => n.id === activeTab)?.label} — مصنع مياه السحاب
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton compact />
            <div className="relative">
              <button
                type="button"
                onClick={openNotifications}
                aria-label="الإشعارات"
                className="relative inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Bell className="w-4 h-4" />
                {(me?.unreadNotifications ?? 0) > 0 && (
                  <span className="absolute -top-1 -left-1 min-w-[18px] h-[18px] rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center px-1 tabular-nums">
                    {me?.unreadNotifications}
                  </span>
                )}
              </button>

              {showNotif && (
                <div className="absolute left-0 mt-2 w-80 max-w-[90vw] rounded-xl border border-slate-200 bg-white shadow-xl z-50 overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100 gap-2">
                    <span className="text-xs font-bold text-slate-900">الإشعارات</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={toggleSound}
                        title={soundEnabled ? 'كتم صوت الإشعارات' : 'تشغيل صوت الإشعارات'}
                        aria-label={soundEnabled ? 'كتم صوت الإشعارات' : 'تشغيل صوت الإشعارات'}
                        className="inline-flex items-center justify-center w-7 h-7 rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"
                      >
                        {soundEnabled ? (
                          <Volume2 className="w-3.5 h-3.5 text-sky-700" />
                        ) : (
                          <VolumeX className="w-3.5 h-3.5 text-slate-400" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={markAllRead}
                        className="text-[11px] text-sky-700 hover:underline cursor-pointer whitespace-nowrap"
                      >
                        تحديد الكل كمقروء
                      </button>
                    </div>
                  </div>
                  {browserPermission === 'default' && (
                    <div className="px-4 py-2.5 bg-sky-50 border-b border-sky-100 flex items-center justify-between gap-2">
                      <span className="text-[11px] text-sky-900 font-medium">
                        تفعيل الإشعارات المنبثقة حتى في الخلفية
                      </span>
                      <button
                        type="button"
                        onClick={() => requestBrowserPermission()}
                        className="inline-flex items-center gap-1 rounded-lg bg-sky-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-sky-800 whitespace-nowrap cursor-pointer"
                      >
                        <BellRing className="w-3 h-3" />
                        تفعيل
                      </button>
                    </div>
                  )}
                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                    {notifications.length === 0 ? (
                      <div className="p-4 text-center text-xs text-slate-500">
                        لا توجد إشعارات حالياً
                      </div>
                    ) : (
                      notifications.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={async () => {
                            if (!n.isRead) {
                              await apiRequest(`/notifications/${n.id}/read`, {
                                method: 'PATCH',
                              }).catch(() => {});
                              setNotifications((prev) =>
                                prev.map((row) =>
                                  row.id === n.id ? { ...row, isRead: true } : row
                                )
                              );
                              await refreshMe();
                            }
                          }}
                          className={`w-full p-3 text-right block hover:bg-slate-50 transition-colors cursor-pointer ${
                            n.isRead ? 'bg-white' : 'bg-sky-50/50'
                          }`}
                        >
                          <div className="text-xs font-semibold text-slate-900">{n.title}</div>
                          <div className="text-xs text-slate-600 mt-0.5">{n.body}</div>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={logout}
              className="lg:hidden inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 text-slate-700 cursor-pointer"
              aria-label="تسجيل الخروج"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Mobile / Tablet Horizontal Sections Bar so all sections including Drivers are 1 tap away */}
        <div className="lg:hidden sticky top-14 z-20 bg-white border-b border-slate-200 px-3 py-2 overflow-x-auto no-print">
          <div className="flex items-center gap-1.5 min-w-max">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                    active
                      ? 'bg-sky-700 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Scrollable Workspace */}
        <main className="flex-1 p-4 lg:p-6 pb-24 lg:pb-8 max-w-7xl w-full mx-auto">
          {activeTab === 'overview' && (
            <div className="space-y-6">
              <div className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h1 className="text-xl font-bold text-slate-900">
                    لوحة إدارة مصنع مياه السحاب
                  </h1>
                  <p className="text-xs sm:text-sm text-slate-500 mt-1">
                    حصون آل جلال، مديرية الوادي، محافظة مأرب، اليمن · العملة: الريال اليمني (YER) ·
                    الدفع نقداً عند الاستلام
                  </p>
                </div>
                {onSwitchView && (
                  <div className="flex items-center gap-2 lg:hidden">
                    <button
                      type="button"
                      onClick={() => onSwitchView('driver')}
                      className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700"
                    >
                      السائق
                    </button>
                    <button
                      type="button"
                      onClick={() => onSwitchView('customer')}
                      className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700"
                    >
                      الزبون
                    </button>
                  </div>
                )}
              </div>

              {/* Real Today Metrics */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="text-xs text-slate-500">طلبات اليوم</div>
                  <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
                    {todayStats?.totalOrders ?? 0}
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    منفذة: {todayStats?.completedOrders ?? 0}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="text-xs text-slate-500">اللترات الموزعة اليوم</div>
                  <div className="text-2xl font-bold text-sky-800 mt-1 tabular-nums">
                    {formatLiters(todayStats?.totalLitersDistributed ?? 0)}
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    الرحلات: {todayStats?.tripCount ?? 0}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="text-xs text-slate-500">مبيعات اليوم</div>
                  <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
                    {formatYER(todayStats?.totalSales ?? 0)}
                  </div>
                  <div className="text-xs text-emerald-700 mt-1">
                    محصّل: {formatYER(todayStats?.totalCollected ?? 0)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="text-xs text-slate-500">مصروفات اليوم</div>
                  <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
                    {formatYER(todayStats?.totalExpenses ?? 0)}
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    المتبقي للتحصيل: {formatYER(todayStats?.totalRemaining ?? 0)}
                  </div>
                </div>
              </div>

              {/* Tankers Fleet Summary */}
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-base font-bold text-slate-900">حالة وايتات المصنع</h2>
                  <button
                    type="button"
                    onClick={() => setActiveTab('trips')}
                    className="text-xs font-semibold text-sky-700 hover:underline cursor-pointer"
                  >
                    إدارة الرحلات والوايتات
                  </button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {tankers.map((t) => (
                    <div
                      key={t.id}
                      className="rounded-lg border border-slate-200 p-4 flex items-center justify-between gap-4"
                    >
                      <div>
                        <div className="font-bold text-slate-900">{t.name}</div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          السائق: {t.defaultDriverName || 'غير مرتبط'} · اللوحة: {t.plateNumber}
                        </div>
                      </div>
                      <div className="text-left">
                        <div className="text-base font-bold text-sky-800 tabular-nums">
                          {formatLiters(t.capacityLiters)}
                        </div>
                        <div className="text-xs text-slate-500">
                          {t.status === 'on_trip' ? 'في رحلة' : 'متاح'}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Quick Navigation Actions */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                {[
                  { label: 'إدارة الطلبات', tab: 'orders' as AdminTab },
                  { label: 'السائقون وحساباتهم', tab: 'drivers' as AdminTab },
                  { label: 'تخصيص واعتماد رحلة', tab: 'trips' as AdminTab },
                  { label: 'العملاء والأسعار', tab: 'customers' as AdminTab },
                  { label: 'المناطق والتسعير الموحد', tab: 'areas' as AdminTab },
                  { label: 'تتبع GPS', tab: 'gps' as AdminTab },
                  { label: 'الحسابات والمصروفات', tab: 'finance' as AdminTab },
                  { label: 'التقارير وملفات Excel', tab: 'reports' as AdminTab },
                  { label: 'الإعدادات واعتماد المدراء والتصفير', tab: 'settings' as AdminTab },
                ].map((q) => (
                  <button
                    key={q.tab}
                    type="button"
                    onClick={() => setActiveTab(q.tab)}
                    className="rounded-xl border border-slate-200 bg-white p-4 text-right text-sm font-semibold text-slate-800 hover:border-sky-600 hover:text-sky-800 transition-colors cursor-pointer"
                  >
                    {q.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {activeTab === 'orders' && <AdminOrdersSection onDataChanged={loadOverview} />}
          {activeTab === 'trips' && <AdminTripsTankersSection onDataChanged={loadOverview} />}
          {activeTab === 'gps' && <AdminGpsSection />}
          {activeTab === 'customers' && <AdminCustomersAreasSection initialTab="customers" />}
          {activeTab === 'areas' && <AdminCustomersAreasSection initialTab="areas" />}
          {activeTab === 'drivers' && <AdminDriversUsersSection />}
          {activeTab === 'finance' && <AdminFinanceReportsSection initialTab="payments" />}
          {activeTab === 'reports' && <AdminFinanceReportsSection initialTab="reports" />}
          {activeTab === 'settings' && <AdminSettingsSection onDataChanged={loadOverview} />}
        </main>
      </div>

      {/* Mobile Slide-Over Navigation Drawer */}
      {mobileMenuOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex justify-start no-print"
          onClick={() => setMobileMenuOpen(false)}
        >
          <div
            className="w-72 max-w-[85vw] h-full bg-white shadow-2xl flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-slate-100 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <img
                  src={BRAND_ASSETS.logo}
                  alt="مياه السحاب"
                  referrerPolicy="no-referrer"
                  className="w-9 h-9 rounded-xl object-cover border border-slate-200 shrink-0"
                />
                <div className="min-w-0">
                  <div className="text-sm font-bold text-slate-900 truncate">لوحة المدير</div>
                  <div className="text-[11px] text-slate-500 truncate">مصنع مياه السحاب</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="إغلاق القائمة"
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {navItems.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-sm font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-sky-700 text-white'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </nav>

            {onSwitchView && (
              <div className="p-3 border-t border-slate-100 space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-400 px-1">
                  التبديل بين التطبيقات
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onSwitchView('driver');
                    }}
                    className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    تطبيق السائق
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onSwitchView('customer');
                    }}
                    className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    تطبيق الزبون
                  </button>
                </div>
              </div>
            )}

            <div className="p-4 border-t border-slate-100">
              <div className="text-xs font-semibold text-slate-900 truncate">
                {me?.profile.fullName}
              </div>
              <div className="text-[11px] text-slate-500 truncate">{me?.profile.email}</div>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  logout();
                }}
                className="mt-3 w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                تسجيل الخروج
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Bottom Navigation Bar (Admin Android / Mobile Web) */}
      <nav className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 grid grid-cols-5 h-16 no-print">
        {[
          { id: 'overview' as AdminTab, label: 'الرئيسية', icon: <LayoutDashboard className="w-5 h-5" /> },
          { id: 'orders' as AdminTab, label: 'الطلبات', icon: <ClipboardList className="w-5 h-5" /> },
          { id: 'trips' as AdminTab, label: 'الرحلات', icon: <Truck className="w-5 h-5" /> },
          { id: 'drivers' as AdminTab, label: 'السائقون', icon: <Users className="w-5 h-5" /> },
        ].map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium cursor-pointer ${
                active ? 'text-sky-700' : 'text-slate-500'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setMobileMenuOpen(true)}
          className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium cursor-pointer ${
            ['gps', 'customers', 'areas', 'finance', 'reports', 'settings'].includes(activeTab)
              ? 'text-sky-700'
              : 'text-slate-500'
          }`}
        >
          <Menu className="w-5 h-5" />
          <span>الأقسام</span>
        </button>
      </nav>
    </div>
  );
};
