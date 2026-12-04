import React, { useCallback, useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { FileSpreadsheet, Plus, Printer, Trash2 } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import {
  EXPENSE_TYPE_LABELS,
  formatDateTime,
  formatLiters,
  formatYER,
} from '../../lib/constants.ts';
import type { AdminOrder } from './AdminOrdersSection.tsx';
import type { TankerItem, TripItem } from './AdminTripsTankersSection.tsx';

interface PaymentRow {
  id: number;
  orderNumber: string;
  customerName: string;
  driverName: string;
  tripNumber: string;
  amount: number;
  orderTotalSnapshot: number;
  remainingAfterPayment: number;
  isOverpaymentAuthorized: boolean;
  overpaymentReason: string | null;
  collectedAt: string;
}

interface ExpenseRow {
  id: number;
  expenseType: string;
  amount: number;
  expenseDate: string;
  description: string;
  tankerName: string | null;
  tripNumber: string | null;
  recorderName: string;
}

interface DailyReport {
  date: string;
  totalOrders: number;
  completedOrders: number;
  cancelledOrders: number;
  totalLitersDistributed: number;
  totalSales: number;
  totalCollected: number;
  totalRemaining: number;
  tripCount: number;
  totalExpenses: number;
  netOperating: number;
  driverPerformance: Array<{
    driverName: string;
    trips: number;
    liters: number;
    collected: number;
  }>;
  tankerPerformance: Array<{
    tankerName: string;
    capacityLiters: number;
    trips: number;
    assignedLiters: number;
    deliveredLiters: number;
  }>;
}

interface MonthlyReport {
  month: string;
  totalSales: number;
  totalCollected: number;
  totalLiters: number;
  activeCustomersCount: number;
  topAreas: Array<{ areaName: string; orderCount: number; liters: number; sales: number }>;
  topCustomers: Array<{
    customerName: string;
    customerPhone: string;
    orderCount: number;
    liters: number;
    sales: number;
  }>;
  tankerComparison: Array<{
    tankerName: string;
    trips: number;
    deliveredLiters: number;
  }>;
  driverComparison: Array<{
    driverName: string;
    trips: number;
    deliveredLiters: number;
  }>;
  fuelExpenses: number;
  totalExpenses: number;
  netOperating: number;
}

interface AuditLogRow {
  id: number;
  actorName: string;
  action: string;
  entityType: string;
  entityId: number | null;
  reason: string | null;
  createdAt: string;
}

export const AdminFinanceReportsSection: React.FC<{
  initialTab?: 'payments' | 'expenses' | 'reports' | 'audit';
}> = ({ initialTab = 'reports' }) => {
  const [subTab, setSubTab] = useState<'payments' | 'expenses' | 'reports' | 'audit'>(initialTab);
  const [payments, setPayments] = useState<PaymentRow[]>([]);
  const [expenses, setExpenses] = useState<ExpenseRow[]>([]);
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [tankers, setTankers] = useState<TankerItem[]>([]);
  const [trips, setTrips] = useState<TripItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);

  const [reportMode, setReportMode] = useState<'daily' | 'monthly'>('daily');
  const [reportDate, setReportDate] = useState(new Date().toISOString().slice(0, 10));
  const [reportMonth, setReportMonth] = useState(new Date().toISOString().slice(0, 7));
  const [dailyReport, setDailyReport] = useState<DailyReport | null>(null);
  const [monthlyReport, setMonthlyReport] = useState<MonthlyReport | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Payment Modal
  const [showPayModal, setShowPayModal] = useState(false);
  const [payForm, setPayForm] = useState({
    orderId: '',
    amount: '',
    isOverpaymentAuthorized: false,
    overpaymentReason: '',
  });

  // Expense Modal
  const [showExpModal, setShowExpModal] = useState(false);
  const [expForm, setExpForm] = useState({
    expenseType: 'fuel',
    amount: '',
    expenseDate: new Date().toISOString().slice(0, 10),
    description: '',
    tankerId: '',
    tripId: '',
  });

  useEffect(() => {
    setSubTab(initialTab);
  }, [initialTab]);

  const loadFinance = useCallback(async () => {
    try {
      const [pay, exp, ords, tk, tr, aud] = await Promise.all([
        apiRequest<PaymentRow[]>('/admin/payments'),
        apiRequest<ExpenseRow[]>('/admin/expenses'),
        apiRequest<AdminOrder[]>('/orders'),
        apiRequest<TankerItem[]>('/admin/tankers'),
        apiRequest<TripItem[]>('/trips'),
        apiRequest<AuditLogRow[]>('/admin/audit-logs'),
      ]);
      setPayments(pay);
      setExpenses(exp);
      setOrders(ords);
      setTankers(tk);
      setTrips(tr);
      setAuditLogs(aud);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل البيانات المالية');
    }
  }, []);

  const loadReports = useCallback(async () => {
    try {
      const [daily, monthly] = await Promise.all([
        apiRequest<DailyReport>(`/admin/reports/daily?date=${reportDate}`),
        apiRequest<MonthlyReport>(`/admin/reports/monthly?month=${reportMonth}`),
      ]);
      setDailyReport(daily);
      setMonthlyReport(monthly);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل التقارير');
    }
  }, [reportDate, reportMonth]);

  useEffect(() => {
    loadFinance();
  }, [loadFinance]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest('/admin/payments', {
        method: 'POST',
        body: {
          orderId: Number(payForm.orderId),
          amount: Number(payForm.amount),
          isOverpaymentAuthorized: payForm.isOverpaymentAuthorized,
          overpaymentReason: payForm.overpaymentReason,
        },
      });
      setShowPayModal(false);
      setPayForm({ orderId: '', amount: '', isOverpaymentAuthorized: false, overpaymentReason: '' });
      await Promise.all([loadFinance(), loadReports()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل الدفعة');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecordExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest('/admin/expenses', {
        method: 'POST',
        body: {
          expenseType: expForm.expenseType,
          amount: Number(expForm.amount),
          expenseDate: expForm.expenseDate,
          description: expForm.description,
          tankerId: expForm.tankerId ? Number(expForm.tankerId) : null,
          tripId: expForm.tripId ? Number(expForm.tripId) : null,
        },
      });
      setShowExpModal(false);
      setExpForm({
        expenseType: 'fuel',
        amount: '',
        expenseDate: new Date().toISOString().slice(0, 10),
        description: '',
        tankerId: '',
        tripId: '',
      });
      await Promise.all([loadFinance(), loadReports()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل المصروف');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteExpense = async (id: number) => {
    try {
      await apiRequest(`/admin/expenses/${id}`, { method: 'DELETE' });
      await Promise.all([loadFinance(), loadReports()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف المصروف');
    }
  };

  const exportReportToExcel = () => {
    const escapeXml = (val: unknown) =>
      String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const buildSheetXml = (name: string, rows: Array<Record<string, unknown>>) => {
      if (rows.length === 0) return '';
      const headers = Object.keys(rows[0]);
      const headerCells = headers
        .map((h) => `<Cell><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`)
        .join('');
      const bodyRows = rows
        .map((row) => {
          const cells = headers
            .map((h) => {
              const v = row[h];
              const isNum = typeof v === 'number' && Number.isFinite(v);
              return `<Cell><Data ss:Type="${isNum ? 'Number' : 'String'}">${escapeXml(v)}</Data></Cell>`;
            })
            .join('');
          return `<Row>${cells}</Row>`;
        })
        .join('');
      return `<Worksheet ss:Name="${escapeXml(name.slice(0, 31))}"><Table><Row>${headerCells}</Row>${bodyRows}</Table></Worksheet>`;
    };

    const sheets: string[] = [];
    let filename = 'miyah-al-sahab-report.xls';

    if (reportMode === 'daily' && dailyReport) {
      filename = `miyah-al-sahab-daily-${dailyReport.date}.xls`;
      sheets.push(
        buildSheetXml('ملخص التقرير اليومي', [
          {
            التاريخ: dailyReport.date,
            'عدد الطلبات': dailyReport.totalOrders,
            'الطلبات المنفذة': dailyReport.completedOrders,
            'الطلبات الملغاة': dailyReport.cancelledOrders,
            'إجمالي اللترات الموزعة': dailyReport.totalLitersDistributed,
            'إجمالي المبيعات (ر.ي)': dailyReport.totalSales,
            'المبالغ المحصلة (ر.ي)': dailyReport.totalCollected,
            'المبالغ المتبقية (ر.ي)': dailyReport.totalRemaining,
            'عدد الرحلات': dailyReport.tripCount,
            'مصروفات اليوم (ر.ي)': dailyReport.totalExpenses,
            'صافي التشغيل (ر.ي)': dailyReport.netOperating,
          },
        ])
      );
      if (dailyReport.tankerPerformance.length > 0) {
        sheets.push(buildSheetXml('أداء الوايتات', dailyReport.tankerPerformance));
      }
      if (dailyReport.driverPerformance.length > 0) {
        sheets.push(buildSheetXml('أداء السائقين', dailyReport.driverPerformance));
      }
    } else if (reportMode === 'monthly' && monthlyReport) {
      filename = `miyah-al-sahab-monthly-${monthlyReport.month}.xls`;
      sheets.push(
        buildSheetXml('الملخص الشهري', [
          {
            الشهر: monthlyReport.month,
            'إجمالي المبيعات (ر.ي)': monthlyReport.totalSales,
            'المبالغ المحصلة (ر.ي)': monthlyReport.totalCollected,
            'إجمالي اللترات': monthlyReport.totalLiters,
            'العملاء النشطون': monthlyReport.activeCustomersCount,
            'مصروفات الوقود (ر.ي)': monthlyReport.fuelExpenses,
            'إجمالي المصروفات (ر.ي)': monthlyReport.totalExpenses,
            'صافي التشغيل (ر.ي)': monthlyReport.netOperating,
          },
        ])
      );
      if (monthlyReport.topAreas.length > 0) {
        sheets.push(buildSheetXml('المناطق الأكثر طلباً', monthlyReport.topAreas));
      }
      if (monthlyReport.topCustomers.length > 0) {
        sheets.push(buildSheetXml('أكثر العملاء شراء', monthlyReport.topCustomers));
      }
    }

    if (sheets.length === 0) return;

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
${sheets.join('\n')}
</Workbook>`;

    const blob = new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {[
            { id: 'reports', label: 'التقارير اليومية والشهرية' },
            { id: 'payments', label: 'الحسابات والمدفوعات' },
            { id: 'expenses', label: 'المصروفات' },
            { id: 'audit', label: 'سجل التدقيق' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id as typeof subTab)}
              className={`px-3.5 py-2 text-xs sm:text-sm font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                subTab === t.id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {subTab === 'payments' && (
          <button
            type="button"
            onClick={() => setShowPayModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            تسجيل تحصيل نقدي
          </button>
        )}
        {subTab === 'expenses' && (
          <button
            type="button"
            onClick={() => setShowExpModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            تسجيل مصروف
          </button>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 no-print">
          {error}
        </div>
      )}

      {/* REPORTS */}
      {subTab === 'reports' && (
        <div className="space-y-6 print-full">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 no-print">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setReportMode('daily')}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                  reportMode === 'daily'
                    ? 'bg-sky-700 text-white'
                    : 'bg-slate-100 text-slate-700'
                }`}
              >
                التقرير اليومي
              </button>
              <button
                type="button"
                onClick={() => setReportMode('monthly')}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                  reportMode === 'monthly'
                    ? 'bg-sky-700 text-white'
                    : 'bg-slate-100 text-slate-700'
                }`}
              >
                التقرير الشهري
              </button>
              {reportMode === 'daily' ? (
                <input
                  type="date"
                  value={reportDate}
                  onChange={(e) => setReportDate(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-mono-num"
                />
              ) : (
                <input
                  type="month"
                  value={reportMonth}
                  onChange={(e) => setReportMonth(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-mono-num"
                />
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={exportReportToExcel}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 cursor-pointer"
              >
                <FileSpreadsheet className="w-4 h-4" />
                تصدير Excel
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                تصدير PDF / طباعة
              </button>
            </div>
          </div>

          {reportMode === 'daily' && dailyReport && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {[
                  { label: 'عدد الطلبات (منفذة / ملغاة)', value: `${dailyReport.totalOrders} (${dailyReport.completedOrders} / ${dailyReport.cancelledOrders})` },
                  { label: 'إجمالي اللترات الموزعة', value: formatLiters(dailyReport.totalLitersDistributed) },
                  { label: 'إجمالي المبيعات', value: formatYER(dailyReport.totalSales) },
                  { label: 'المبالغ المحصلة', value: formatYER(dailyReport.totalCollected) },
                  { label: 'المبالغ المتبقية', value: formatYER(dailyReport.totalRemaining) },
                  { label: 'عدد الرحلات', value: String(dailyReport.tripCount) },
                  { label: 'مصروفات اليوم', value: formatYER(dailyReport.totalExpenses) },
                  { label: 'صافي التشغيل النقدي', value: formatYER(dailyReport.netOperating) },
                ].map((stat) => (
                  <div key={stat.label} className="rounded-xl border border-slate-200 bg-white p-4">
                    <div className="text-xs text-slate-500">{stat.label}</div>
                    <div className="text-lg font-bold text-slate-900 mt-1 tabular-nums">
                      {stat.value}
                    </div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <h4 className="text-sm font-bold text-slate-900 mb-3">أداء الوايتات اليوم</h4>
                  {dailyReport.tankerPerformance.length === 0 ? (
                    <p className="text-xs text-slate-500">لا توجد رحلات وايتات في هذا اليوم.</p>
                  ) : (
                    <div className="space-y-2 text-sm">
                      {dailyReport.tankerPerformance.map((tp) => (
                        <div
                          key={tp.tankerName}
                          className="flex items-center justify-between py-2 border-b border-slate-100 last:border-0"
                        >
                          <div>
                            <div className="font-semibold text-slate-900">{tp.tankerName}</div>
                            <div className="text-xs text-slate-500">
                              {tp.trips} رحلات · السعة {formatLiters(tp.capacityLiters)}
                            </div>
                          </div>
                          <div className="text-left tabular-nums">
                            <div className="font-bold text-sky-800">
                              {formatLiters(tp.deliveredLiters)}
                            </div>
                            <div className="text-xs text-slate-500">
                              مخصص: {formatLiters(tp.assignedLiters)}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <h4 className="text-sm font-bold text-slate-900 mb-3">أداء السائقين اليوم</h4>
                  {dailyReport.driverPerformance.length === 0 ? (
                    <p className="text-xs text-slate-500">لا توجد تسليمات مسجلة في هذا اليوم.</p>
                  ) : (
                    <div className="space-y-2 text-sm">
                      {dailyReport.driverPerformance.map((dp) => (
                        <div
                          key={dp.driverName}
                          className="flex items-center justify-between py-2 border-b border-slate-100 last:border-0"
                        >
                          <div>
                            <div className="font-semibold text-slate-900">{dp.driverName}</div>
                            <div className="text-xs text-slate-500">{dp.trips} رحلات</div>
                          </div>
                          <div className="text-left tabular-nums">
                            <div className="font-bold text-slate-900">
                              {formatLiters(dp.liters)}
                            </div>
                            <div className="text-xs text-emerald-700">
                              تحصيل: {formatYER(dp.collected)}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {reportMode === 'monthly' && monthlyReport && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {[
                  { label: 'إجمالي مبيعات الشهر', value: formatYER(monthlyReport.totalSales) },
                  { label: 'إجمالي اللترات الموزعة', value: formatLiters(monthlyReport.totalLiters) },
                  { label: 'العملاء النشطون', value: String(monthlyReport.activeCustomersCount) },
                  { label: 'المبالغ المحصلة', value: formatYER(monthlyReport.totalCollected) },
                  { label: 'مصروفات الوقود', value: formatYER(monthlyReport.fuelExpenses) },
                  { label: 'إجمالي المصروفات', value: formatYER(monthlyReport.totalExpenses) },
                  { label: 'صافي التشغيل الشهري', value: formatYER(monthlyReport.netOperating) },
                ].map((stat) => (
                  <div key={stat.label} className="rounded-xl border border-slate-200 bg-white p-4">
                    <div className="text-xs text-slate-500">{stat.label}</div>
                    <div className="text-lg font-bold text-slate-900 mt-1 tabular-nums">
                      {stat.value}
                    </div>
                  </div>
                ))}
              </div>

              {monthlyReport.topAreas.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <h4 className="text-sm font-bold text-slate-900 mb-4">
                    أكثر المناطق طلباً في شهر {monthlyReport.month}
                  </h4>
                  <div className="h-64 w-full" dir="ltr">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={monthlyReport.topAreas}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="areaName" tick={{ fontSize: 12 }} />
                        <YAxis tick={{ fontSize: 12 }} />
                        <Tooltip />
                        <Bar dataKey="liters" name="اللترات" fill="#0369A1" radius={[6, 6, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <h4 className="text-sm font-bold text-slate-900 mb-3">أكثر العملاء شراءً</h4>
                  {monthlyReport.topCustomers.length === 0 ? (
                    <p className="text-xs text-slate-500">لا توجد بيانات لهذا الشهر بعد.</p>
                  ) : (
                    <div className="space-y-2 text-sm">
                      {monthlyReport.topCustomers.map((c) => (
                        <div
                          key={c.customerPhone}
                          className="flex items-center justify-between py-2 border-b border-slate-100 last:border-0"
                        >
                          <div>
                            <div className="font-semibold text-slate-900">{c.customerName}</div>
                            <div className="text-xs text-slate-500">
                              {c.orderCount} طلبات · {formatLiters(c.liters)}
                            </div>
                          </div>
                          <div className="font-bold text-sky-800 tabular-nums">
                            {formatYER(c.sales)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <h4 className="text-sm font-bold text-slate-900 mb-3">
                    مقارنة أداء الوايتات والسائقين
                  </h4>
                  {monthlyReport.tankerComparison.length === 0 ? (
                    <p className="text-xs text-slate-500">لا توجد رحلات في هذا الشهر بعد.</p>
                  ) : (
                    <div className="space-y-2 text-sm">
                      {monthlyReport.tankerComparison.map((tk) => (
                        <div
                          key={tk.tankerName}
                          className="flex items-center justify-between py-2 border-b border-slate-100 last:border-0"
                        >
                          <span className="font-semibold text-slate-900">
                            {tk.tankerName} ({tk.trips} رحلة)
                          </span>
                          <span className="font-bold text-sky-800 tabular-nums">
                            {formatLiters(tk.deliveredLiters)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* PAYMENTS LEDGER */}
      {subTab === 'payments' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">رقم الطلب</th>
                  <th className="py-3 px-4">العميل</th>
                  <th className="py-3 px-4">قيمة الطلب</th>
                  <th className="py-3 px-4">المبلغ المحصل</th>
                  <th className="py-3 px-4">المتبقي بعد التحصيل</th>
                  <th className="py-3 px-4">السائق / المحصّل</th>
                  <th className="py-3 px-4">رقم الرحلة</th>
                  <th className="py-3 px-4">تاريخ التحصيل</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {payments.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-slate-500">
                      لا توجد تحصيلات مالية مسجلة بعد.
                    </td>
                  </tr>
                ) : (
                  payments.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 font-mono-num text-xs font-semibold text-slate-900">
                        {p.orderNumber}
                      </td>
                      <td className="py-3 px-4 text-slate-800">{p.customerName}</td>
                      <td className="py-3 px-4 tabular-nums">{formatYER(p.orderTotalSnapshot)}</td>
                      <td className="py-3 px-4 tabular-nums font-bold text-emerald-700">
                        {formatYER(p.amount)}
                      </td>
                      <td className="py-3 px-4 tabular-nums text-slate-700">
                        {formatYER(p.remainingAfterPayment)}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700">{p.driverName}</td>
                      <td className="py-3 px-4 font-mono-num text-xs text-slate-500">
                        {p.tripNumber}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-500">
                        {formatDateTime(p.collectedAt)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* EXPENSES */}
      {subTab === 'expenses' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">التاريخ</th>
                  <th className="py-3 px-4">النوع</th>
                  <th className="py-3 px-4">القيمة</th>
                  <th className="py-3 px-4">الوصف</th>
                  <th className="py-3 px-4">الوايت / الرحلة</th>
                  <th className="py-3 px-4">المسجّل</th>
                  <th className="py-3 px-4">حذف</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {expenses.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-500">
                      لا توجد مصروفات مسجلة بعد.
                    </td>
                  </tr>
                ) : (
                  expenses.map((e) => (
                    <tr key={e.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 font-mono-num text-xs">{e.expenseDate}</td>
                      <td className="py-3 px-4 font-medium text-slate-900">
                        {EXPENSE_TYPE_LABELS[e.expenseType] || e.expenseType}
                      </td>
                      <td className="py-3 px-4 tabular-nums font-bold text-rose-700">
                        {formatYER(e.amount)}
                      </td>
                      <td className="py-3 px-4 text-slate-700">{e.description}</td>
                      <td className="py-3 px-4 text-xs text-slate-500">
                        {e.tankerName || 'المصنع'} {e.tripNumber ? `· ${e.tripNumber}` : ''}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600">{e.recorderName}</td>
                      <td className="py-3 px-4">
                        <button
                          type="button"
                          onClick={() => handleDeleteExpense(e.id)}
                          className="text-rose-600 hover:text-rose-800 p-1 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* AUDIT LOGS */}
      {subTab === 'audit' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 font-semibold text-slate-600">
                  <th className="py-3 px-4">التوقيت</th>
                  <th className="py-3 px-4">المستخدم</th>
                  <th className="py-3 px-4">الإجراء</th>
                  <th className="py-3 px-4">السجل</th>
                  <th className="py-3 px-4">السبب / التفاصيل</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.map((a) => (
                  <tr key={a.id}>
                    <td className="py-2.5 px-4 whitespace-nowrap text-slate-500">
                      {formatDateTime(a.createdAt)}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-900">{a.actorName}</td>
                    <td className="py-2.5 px-4 font-mono-num text-sky-800">{a.action}</td>
                    <td className="py-2.5 px-4 text-slate-600">
                      {a.entityType} #{a.entityId ?? '—'}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700">{a.reason || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Record Payment Modal */}
      {showPayModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleRecordPayment}
            className="w-full max-w-md rounded-xl bg-white p-6 border border-slate-200 shadow-xl space-y-4"
          >
            <h3 className="text-base font-bold text-slate-900">تسجيل تحصيل نقدي</h3>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">الطلب</label>
              <select
                required
                value={payForm.orderId}
                onChange={(e) => setPayForm({ ...payForm, orderId: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                <option value="">اختر الطلب...</option>
                {orders
                  .filter((o) => !['cancelled', 'rejected'].includes(o.status))
                  .map((o) => (
                    <option key={o.id} value={o.id}>
                      #{o.orderNumber} — {o.customerName} (المتبقي: {formatYER(o.remainingAmount)})
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                المبلغ المحصل (ريال يمني)
              </label>
              <input
                type="number"
                min={1}
                step="0.5"
                required
                value={payForm.amount}
                onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={payForm.isOverpaymentAuthorized}
                onChange={(e) =>
                  setPayForm({ ...payForm, isOverpaymentAuthorized: e.target.checked })
                }
              />
              تفويض إداري لتحصيل مبلغ يتجاوز المستحق (يتطلب توثيق السبب)
            </label>
            {payForm.isOverpaymentAuthorized && (
              <input
                type="text"
                required
                minLength={4}
                placeholder="سبب تجاوز المبلغ المستحق..."
                value={payForm.overpaymentReason}
                onChange={(e) => setPayForm({ ...payForm, overpaymentReason: e.target.value })}
                className="w-full rounded-lg border border-amber-300 px-3 py-2 text-sm"
              />
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowPayModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 cursor-pointer"
              >
                حفظ التحصيل
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Record Expense Modal */}
      {showExpModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleRecordExpense}
            className="w-full max-w-md rounded-xl bg-white p-6 border border-slate-200 shadow-xl space-y-4"
          >
            <h3 className="text-base font-bold text-slate-900">تسجيل مصروف جديد</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">النوع</label>
                <select
                  value={expForm.expenseType}
                  onChange={(e) => setExpForm({ ...expForm, expenseType: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  {Object.entries(EXPENSE_TYPE_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">التاريخ</label>
                <input
                  type="date"
                  required
                  value={expForm.expenseDate}
                  onChange={(e) => setExpForm({ ...expForm, expenseDate: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                القيمة (ريال يمني)
              </label>
              <input
                type="number"
                min={1}
                step="0.5"
                required
                value={expForm.amount}
                onChange={(e) => setExpForm({ ...expForm, amount: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-num"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">الوصف</label>
              <input
                type="text"
                required
                placeholder="مثال: تعبئة ديزل للوايت الثاني..."
                value={expForm.description}
                onChange={(e) => setExpForm({ ...expForm, description: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  الوايت المرتبط (اختياري)
                </label>
                <select
                  value={expForm.tankerId}
                  onChange={(e) => setExpForm({ ...expForm, tankerId: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="">عام للمصنع</option>
                  {tankers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  الرحلة (اختياري)
                </label>
                <select
                  value={expForm.tripId}
                  onChange={(e) => setExpForm({ ...expForm, tripId: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="">بدون رحلة</option>
                  {trips.slice(0, 20).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.tripNumber}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowExpModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 cursor-pointer"
              >
                حفظ المصروف
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
