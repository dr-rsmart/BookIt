import { useState, useEffect, useCallback } from 'react';
import { Navigate } from 'react-router-dom';
import { Download, BarChart3, Users, UserX, Banknote } from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { toast } from 'sonner';
import { bookingsApi, type BookingReport } from '../../services/api';
import { useMyProvider } from '../../hooks/useMyProvider';
import { useSSE } from '../../hooks/useSSE';
import DashboardSubNav from '../../components/dashboard/DashboardSubNav';
import { Button, Input, Label, Spinner, Badge } from '../../components/ui';
import { todayStr, addDaysToDateStr, formatZAR, formatDateHuman } from '../../lib/utils';

export default function DashboardReports() {
  const { provider, loading } = useMyProvider();
  const [fromDate, setFromDate] = useState(() => addDaysToDateStr(todayStr(), -30).dateStr);
  const [toDate, setToDate] = useState(() => todayStr());
  const [report, setReport] = useState<BookingReport | null>(null);
  const [fetching, setFetching] = useState(false);
  const [exporting, setExporting] = useState<string | null>(null);

  const loadReport = useCallback(async () => {
    if (!provider) return;
    setFetching(true);
    try {
      const res = await bookingsApi.report({
        provider_id: provider.id,
        from: fromDate,
        to: toDate,
      });
      setReport(res);
    } catch (err: any) {
      toast.error(err.message || 'Could not load report');
    } finally {
      setFetching(false);
    }
  }, [provider, fromDate, toDate]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  useSSE(['booking:created', 'booking:updated'], () => {
    void loadReport();
  });

  const handleExport = async (section: 'bookings' | 'clients') => {
    if (!provider) return;
    setExporting(section);
    try {
      const blob = await bookingsApi.exportCsv({
        provider_id: provider.id,
        from: fromDate,
        to: toDate,
        section,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `bookit-${section}-${fromDate}-to-${toDate}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success(`Exported ${section} CSV.`);
    } catch (err: any) {
      toast.error(err.message || 'Export failed');
    } finally {
      setExporting(null);
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center py-24">
        <Spinner className="h-6 w-6" />
      </div>
    );
  }
  if (!provider) return <Navigate to="/dashboard" replace />;

  const activeHours = (report?.byHour || []).filter((h) => h.hour >= 6 && h.hour <= 21);

  return (
    <div>
      <DashboardSubNav />
      <div className="mx-auto w-full max-w-6xl space-y-8 px-4 py-8 sm:px-5 sm:py-10">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl text-foreground sm:text-3xl">
              Reporting & Client Billing
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Track bookings, no-shows, busy periods, repeat clients, and export statements for
              billing.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              className="rounded-full"
              disabled={exporting !== null}
              onClick={() => handleExport('bookings')}
            >
              <Download className="mr-1.5 h-4 w-4" />
              {exporting === 'bookings' ? 'Exporting…' : 'Export Bookings CSV'}
            </Button>
            <Button
              className="rounded-full"
              disabled={exporting !== null}
              onClick={() => handleExport('clients')}
            >
              <Download className="mr-1.5 h-4 w-4" />
              {exporting === 'clients' ? 'Exporting…' : 'Export Client Billing CSV'}
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-end gap-4 rounded-3xl border border-border bg-card p-5">
          <div>
            <Label htmlFor="rep-from">From date</Label>
            <Input
              id="rep-from"
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="mt-1.5 w-44"
            />
          </div>
          <div>
            <Label htmlFor="rep-to">To date</Label>
            <Input
              id="rep-to"
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="mt-1.5 w-44"
            />
          </div>
          {fetching && <Spinner className="h-5 w-5" />}
        </div>
        {report && (
          <>
            <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
              <div className="rounded-2xl border border-border bg-card p-4 sm:p-5">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">Total Bookings</span>
                  <BarChart3 className="h-4 w-4 text-primary" />
                </div>
                <p className="mt-2 font-display text-2xl text-foreground sm:text-3xl">
                  {report.totals.total}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {report.totals.completed} completed · {report.totals.confirmed} confirmed
                </p>
              </div>

              <div className="rounded-2xl border border-border bg-card p-4 sm:p-5">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">No-Shows & Cancelled</span>
                  <UserX className="h-4 w-4 text-primary" />
                </div>
                <p className="mt-2 font-display text-2xl text-foreground sm:text-3xl">
                  {report.totals.no_show} / {report.totals.cancelled}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {report.totals.noShowRate}% no-show · {report.totals.cancellationRate}% cancelled
                </p>
              </div>

              <div className="rounded-2xl border border-border bg-card p-4 sm:p-5">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">Repeat Clients</span>
                  <Users className="h-4 w-4 text-primary" />
                </div>
                <p className="mt-2 font-display text-2xl text-foreground sm:text-3xl">
                  {report.repeatClientCount} / {report.uniqueClients}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">clients with 2+ appointments</p>
              </div>

              <div className="rounded-2xl border border-border bg-card p-4 sm:p-5">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">Completed Revenue</span>
                  <Banknote className="h-4 w-4 text-primary" />
                </div>
                <p className="mt-2 font-display text-2xl text-foreground sm:text-3xl">
                  {formatZAR(report.totals.revenue) || 'R0'}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">billable completed bookings</p>
              </div>
            </div>

            {report.capacity &&
              (report.capacity.guests > 0 ||
                report.capacity.participants > 0 ||
                report.capacity.vehicles > 0 ||
                report.capacity.seatsOffered > 0 ||
                report.capacity.events.length > 0) && (
              <div className="rounded-3xl border border-border bg-card p-5 sm:p-6">
                <h2 className="font-display text-lg text-foreground">People & capacity filled</h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  Booking counts stay separate from seats and places filled.
                </p>
                <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {report.capacity.guests > 0 && (
                    <div className="rounded-2xl border border-border p-4">
                      <p className="text-xs text-muted-foreground">Restaurant guests</p>
                      <p className="mt-1 font-display text-2xl text-foreground">
                        {report.capacity.guests}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        a table of four = 1 reservation, 4 guests
                      </p>
                    </div>
                  )}
                  {report.capacity.participants > 0 && (
                    <div className="rounded-2xl border border-border p-4">
                      <p className="text-xs text-muted-foreground">Class / event participants</p>
                      <p className="mt-1 font-display text-2xl text-foreground">
                        {report.capacity.participants}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        places filled across classes & events
                      </p>
                    </div>
                  )}
                  {report.capacity.vehicles > 0 && (
                    <div className="rounded-2xl border border-border p-4">
                      <p className="text-xs text-muted-foreground">Workshop vehicles</p>
                      <p className="mt-1 font-display text-2xl text-foreground">
                        {report.capacity.vehicles}
                      </p>
                      <p className="text-[11px] text-muted-foreground">vehicles booked in range</p>
                    </div>
                  )}
                </div>
                {report.capacity.seatsOffered > 0 && (
                  <div className="mt-3 rounded-2xl border border-border p-4">
                    <p className="text-xs text-muted-foreground">Seats / places across opened times</p>
                    <p className="mt-1 text-sm text-foreground">
                      <span className="font-display text-xl">{report.capacity.seatsFilled}</span> filled ·{' '}
                      <span className="font-display text-xl">{report.capacity.seatsRemaining}</span> remaining of{' '}
                      {report.capacity.seatsOffered}
                    </p>
                  </div>
                )}
                {report.capacity.events.length > 0 && (
                  <div className="mt-3 space-y-1.5">
                    <p className="text-xs font-medium text-foreground">Events & open play</p>
                    {report.capacity.events.map((ev) => (
                      <p key={ev.id} className="text-xs text-muted-foreground">
                        {formatDateHuman(ev.date)} · {ev.name}: 1 event, {ev.filled} of {ev.capacity} places
                        filled ({ev.remaining} left)
                      </p>
                    ))}
                  </div>
                )}
                {report.capacity.vehiclesByDay.length > 0 && (
                  <p className="mt-3 text-xs text-muted-foreground">
                    {report.capacity.vehiclesByDay
                      .map(
                        (d) =>
                          formatDateHuman(d.date) +
                          ': ' +
                          d.count +
                          ' booked' +
                          (d.remaining != null ? ', ' + d.remaining + ' available' : ''),
                      )
                      .join(' · ')}
                  </p>
                )}
              </div>
            )}

            <div className="rounded-3xl border border-border bg-card p-5 sm:p-6">
              <h2 className="font-display text-lg text-foreground">
                Busy periods (bookings by hour of day)
              </h2>
              <div className="mt-4 h-60 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={activeHours}>
                    <CartesianGrid strokeDasharray="3 3" opacity={0.25} />
                    <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Bar dataKey="count" name="Bookings" fill="#EE361C" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
            <div className="rounded-3xl border border-border bg-card p-5 sm:p-6">
              <h2 className="font-display text-lg text-foreground">
                Clients & Repeat Visits (for billing)
              </h2>
              {report.clients.length === 0 ? (
                <p className="mt-4 text-sm text-muted-foreground">No bookings in this date range.</p>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-border text-xs uppercase text-muted-foreground">
                      <tr>
                        <th className="py-2 pr-4">Client</th>
                        <th className="py-2 pr-4">Visits</th>
                        <th className="py-2 pr-4">Completed</th>
                        <th className="py-2 pr-4">No-Shows</th>
                        <th className="py-2 pr-4">Billable Total</th>
                        <th className="py-2">Last Visit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {report.clients.map((c) => (
                        <tr key={c.key}>
                          <td className="py-3 pr-4">
                            <p className="font-medium text-foreground">{c.name || c.email}</p>
                            <p className="text-xs text-muted-foreground">
                              {c.email}
                              {c.phone ? ` · ${c.phone}` : ''}
                            </p>
                          </td>
                          <td className="py-3 pr-4">
                            <span className="font-medium text-foreground">{c.visits}</span>
                            {c.visits > 1 && (
                              <Badge
                                variant="outline"
                                className="ml-2 border-primary/30 bg-primary/5 text-[10px] text-primary"
                              >
                                Repeat
                              </Badge>
                            )}
                          </td>
                          <td className="py-3 pr-4">{c.completed}</td>
                          <td className="py-3 pr-4">{c.no_show}</td>
                          <td className="py-3 pr-4 font-medium text-foreground">
                            {formatZAR(c.revenue) || 'R0'}
                          </td>
                          <td className="py-3 text-xs text-muted-foreground">
                            {formatDateHuman(c.lastVisit)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
