/**
 * Platform Master Control Center (`/master`)
 * ------------------------------------------
 * Cross-tenant KPIs, Business Tenant Onboarding, Tenant Suspension/Reactivation,
 * and 1-Click Business Impersonation (modeled on TimeTrack's Master Console).
 */

import { useState, useEffect, useCallback, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ShieldCheck,
  Building2,
  Users,
  CalendarCheck,
  Banknote,
  Plus,
  ExternalLink,
  Copy,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  masterApi,
  type MasterStats,
  type MasterProviderItem,
  type MasterUserItem,
  type SupportTicketRecord,
} from '../services/api';
import { useAuth } from '../context/AuthContext';
import {
  Badge,
  Button,
  ConfirmDialog,
  DialogModal,
  Input,
  Select,
  Label,
  Spinner,
  Switch,
} from '../components/ui';
import { BROWSE_CATEGORIES, resolveCategoryTemplate, formatZAR } from '../lib/utils';

// Months since tenant onboarding — supports the 12-month billing rule
// (businesses that have not converted to a paid plan after 12 months).
function monthsSince(iso: string): number {
  const start = new Date(iso);
  const now = new Date();
  return Math.max(0, Math.floor((now.getTime() - start.getTime()) / (30.44 * 24 * 60 * 60 * 1000)));
}

export default function MasterConsole() {
  const { refresh: refreshAuth } = useAuth();
  const navigate = useNavigate();

  const [stats, setStats] = useState<MasterStats | null>(null);
  const [providers, setProviders] = useState<MasterProviderItem[]>([]);
  const [users, setUsers] = useState<MasterUserItem[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [tickets, setTickets] = useState<SupportTicketRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  const [onboardOpen, setOnboardOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tempPasswordModal, setTempPasswordModal] = useState<{
    email: string;
    password: string;
  } | null>(null);

  const [form, setForm] = useState({
    name: '',
    category: 'Hair, Beauty & Wellness',
    city: 'Johannesburg',
    phone: '',
    street: '',
    billingTier: 'standard',
    vatNumber: '',
    registrationNumber: '',
    adminFirstName: '',
    adminSurname: '',
    adminEmail: '',
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [s, p, u, t] = await Promise.all([
        masterApi.stats(),
        masterApi.listProviders(),
        masterApi.listUsers().catch(() => ({ items: [] })),
        masterApi.listTickets().catch(() => ({ items: [] })),
      ]);
      setStats(s);
      setProviders(p.items);
      setUsers(u.items);
      setTickets(t.items);
    } catch (err: any) {
      toast.error(err.message || 'Failed to load Master Console');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleOnboard = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await masterApi.onboardProvider(form);
      toast.success(res.message);
      setOnboardOpen(false);
      setTempPasswordModal({
        email: form.adminEmail,
        password: res.temporaryPassword,
      });
      setForm({
        name: '',
        category: 'Hair, Beauty & Wellness',
        city: 'Johannesburg',
        phone: '',
        street: '',
        billingTier: 'standard',
        vatNumber: '',
        registrationNumber: '',
        adminFirstName: '',
        adminSurname: '',
        adminEmail: '',
      });
      void loadAll();
    } catch (err: any) {
      toast.error(err.message || 'Failed to onboard business');
    } finally {
      setSaving(false);
    }
  };

  const handleImpersonate = async (providerId: string) => {
    try {
      const res = await masterApi.impersonate(providerId);
      toast.success(res.message);
      await refreshAuth();
      navigate('/dashboard');
    } catch (err: any) {
      toast.error(err.message || 'Could not impersonate business');
    }
  };

  const filtered = providers.filter(
    (p) =>
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      p.city.toLowerCase().includes(search.toLowerCase()) ||
      p.ownerEmail.toLowerCase().includes(search.toLowerCase()) ||
      p.category.toLowerCase().includes(search.toLowerCase()),
  );

  if (loading) {
    return (
      <div className="flex justify-center py-24">
        <Spinner className="h-6 w-6" />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-6xl space-y-8 px-4 py-8 sm:space-y-10 sm:px-5 sm:py-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-primary">
            <ShieldCheck className="h-5 w-5" />
            <span className="text-xs font-semibold uppercase tracking-widest">
              Platform Master Governance
            </span>
          </div>
          <h1 className="mt-2 font-display text-2xl text-foreground sm:text-4xl">
            BookIt! Control Center
          </h1>
          <p className="mt-1 text-sm text-muted-foreground sm:text-base">
            Cross-tenant oversight, business onboarding, tenant suspension & live impersonation.
          </p>
        </div>

        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <Button
            variant="outline"
            className="flex-1 rounded-full sm:flex-none"
            onClick={() => navigate('/demo')}
          >
            <Sparkles className="mr-2 h-4 w-4" /> Open Simulator
          </Button>
          <Button className="flex-1 rounded-full sm:flex-none" onClick={() => setOnboardOpen(true)}>
            <Plus className="mr-2 h-4 w-4" /> Onboard Business
          </Button>
        </div>
      </div>

      {/* Platform KPI Grid */}
      {stats && (
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          <div className="rounded-2xl border border-border bg-card p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground sm:text-sm">Active Businesses</span>
              <Building2 className="h-4 w-4 shrink-0 text-primary" />
            </div>
            <p className="mt-2 font-display text-2xl text-foreground sm:mt-3 sm:text-3xl">
              {stats.activeProviders} / {stats.totalProviders}
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground sm:text-xs">
              {stats.publishedProviders} published in directory
            </p>
          </div>

          <div className="rounded-2xl border border-border bg-card p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground sm:text-sm">Platform Users & Team</span>
              <Users className="h-4 w-4 shrink-0 text-primary" />
            </div>
            <p className="mt-2 font-display text-2xl text-foreground sm:mt-3 sm:text-3xl">
              {stats.totalUsers}
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground sm:text-xs">
              {stats.totalProfessionals} professionals · {stats.totalServices} services
            </p>
          </div>

          <div className="rounded-2xl border border-border bg-card p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground sm:text-sm">Total Bookings</span>
              <CalendarCheck className="h-4 w-4 shrink-0 text-primary" />
            </div>
            <p className="mt-2 font-display text-2xl text-foreground sm:mt-3 sm:text-3xl">
              {stats.totalBookings}
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground sm:text-xs">
              {stats.todayBookings} today · {stats.openSlots} open slots
            </p>
          </div>

          <div className="rounded-2xl border border-border bg-card p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground sm:text-sm">
                Platform Completed GMV
              </span>
              <Banknote className="h-4 w-4 shrink-0 text-primary" />
            </div>
            <p className="mt-2 font-display text-2xl text-foreground sm:mt-3 sm:text-3xl">
              {formatZAR(stats.completedRevenue) || 'R0'}
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground sm:text-xs">
              completed appointments
            </p>
          </div>
        </div>
      )}

      {/* Tenant Directory */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 sm:gap-4">
          <h2 className="font-display text-xl text-foreground sm:text-2xl">
            Registered Business Tenants
          </h2>
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search business, city or owner email…"
            className="h-11 w-full rounded-full bg-card sm:h-10 sm:max-w-xs"
          />
        </div>

        <div className="space-y-4">
          {filtered.map((item) => (
            <div
              key={item.id}
              className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-4 sm:p-5"
            >
              <div className="min-w-0 flex-1 sm:min-w-[240px]">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-display text-lg text-foreground">{item.name}</p>
                  <Badge variant="outline">{item.category}</Badge>
                  <Badge
                    variant="outline"
                    className={
                      item.isActive
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                        : 'border-rose-200 bg-rose-50 text-rose-700'
                    }
                  >
                    {item.isActive ? 'Active' : 'Suspended'}
                  </Badge>
                </div>
                <p className="mt-1 break-words text-sm text-muted-foreground">
                  {item.city} · Owner: <span className="text-foreground">{item.ownerFullName}</span>{' '}
                  ({item.ownerEmail})
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {item.serviceCount} services · {item.professionalCount} professionals ·{' '}
                  {item.bookingCount} bookings · {item.slotCount} slots
                </p>
                <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  Onboarded {item.createdAt.slice(0, 10)} · {monthsSince(item.createdAt)} months
                  {monthsSince(item.createdAt) >= 12 && (
                    <Badge
                      variant="outline"
                      className="border-amber-300 bg-amber-50 text-amber-700"
                    >
                      12m+ — billing due
                    </Badge>
                  )}
                </p>
              </div>

              <div className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3 sm:w-auto sm:justify-end sm:gap-3 sm:border-0 sm:pt-0">
                <div className="flex items-center gap-1.5">
                  <Label htmlFor={`cat-${item.id}`} className="sr-only">
                    Category
                  </Label>
                  <Select
                    id={`cat-${item.id}`}
                    aria-label={`Category for ${item.name}`}
                    value={resolveCategoryTemplate(item.category, item.templateId).id}
                    onChange={async (e) => {
                      const nextCategory = e.target.value;
                      try {
                        const res = await masterApi.updateProviderCategory(item.id, nextCategory);
                        toast.success(res.message);
                        void loadAll();
                      } catch (err: any) {
                        toast.error(err.message || 'Could not update category');
                      }
                    }}
                    className="h-8 w-44 rounded-full text-xs sm:w-52"
                  >
                    {BROWSE_CATEGORIES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </Select>
                </div>

                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  Active
                  <Switch
                    checked={item.isActive}
                    onCheckedChange={async (nextActive) => {
                      const res = await masterApi.toggleProviderStatus(item.id, nextActive);
                      toast.success(res.message);
                      void loadAll();
                    }}
                  />
                </label>

                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    className="rounded-full"
                    onClick={() => navigate(`/providers/${item.id}`)}
                  >
                    Public Page
                  </Button>

                  <Button
                    size="sm"
                    className="rounded-full"
                    onClick={() => handleImpersonate(item.id)}
                  >
                    <ExternalLink className="mr-1.5 h-3.5 w-3.5" /> Impersonate
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Support, Business Onboarding Enquiries & Bad-User Reports */}
      <section className="space-y-4">
        <h2 className="font-display text-xl text-foreground sm:text-2xl">
          Onboarding Enquiries, Support & User Reports
        </h2>
        {tickets.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-border p-6 text-sm text-muted-foreground">
            No support tickets or onboarding enquiries yet.
          </p>
        ) : (
          <div className="space-y-3">
            {tickets.map((t) => (
              <div
                key={t.id}
                className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-border bg-card p-4"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">{t.type}</Badge>
                    <Badge
                      variant="outline"
                      className={
                        t.status === 'open'
                          ? 'border-amber-200 bg-amber-50 text-amber-700'
                          : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      }
                    >
                      {t.status}
                    </Badge>
                    <span className="text-sm font-medium text-foreground">
                      {t.name || t.email} ({t.email})
                    </span>
                  </div>
                  <p className="text-sm text-muted-foreground">{t.message}</p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="rounded-full"
                  onClick={async () => {
                    const next = t.status === 'open' ? 'resolved' : 'open';
                    const res = await masterApi.resolveTicket(t.id, next);
                    toast.success(res.message);
                    void loadAll();
                  }}
                >
                  {t.status === 'open' ? 'Mark resolved' : 'Reopen'}
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* User Directory & Bad-User Moderation (Block / Delete) */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-xl text-foreground sm:text-2xl">
            Platform Users (Block / Delete Abusive Accounts)
          </h2>
          <Input
            value={userSearch}
            onChange={(e) => setUserSearch(e.target.value)}
            placeholder="Search user name or email…"
            className="h-10 w-full rounded-full bg-card sm:max-w-xs"
          />
        </div>
        <div className="space-y-3">
          {users
            .filter(
              (u) =>
                u.email.toLowerCase().includes(userSearch.toLowerCase()) ||
                u.fullName.toLowerCase().includes(userSearch.toLowerCase()),
            )
            .slice(0, 30)
            .map((u) => (
              <div
                key={u.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card p-4"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">{u.fullName}</span>
                    <span className="text-xs text-muted-foreground">({u.email})</span>
                    <Badge variant="outline">{u.role}</Badge>
                    {u.isBlocked && (
                      <Badge variant="destructive" className="text-[10px]">
                        Blocked
                      </Badge>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {u.bookingCount} bookings
                    {u.providerName ? ` · ${u.providerName}` : ''}
                  </p>
                </div>
                {u.role !== 'master' && (
                  <div className="flex items-center gap-3">
                    <label className="flex items-center gap-2 text-xs text-muted-foreground">
                      Blocked
                      <Switch
                        checked={u.isBlocked}
                        onCheckedChange={async (nextBlocked) => {
                          const res = await masterApi.blockUser(
                            u.id,
                            nextBlocked,
                            'Abuse / policy violation',
                          );
                          toast.success(res.message);
                          void loadAll();
                        }}
                      />
                    </label>
                    <ConfirmDialog
                      title={`Delete ${u.email}?`}
                      description="This permanently deletes the user account and releases any upcoming bookings."
                      confirmLabel="Delete account"
                      onConfirm={async () => {
                        const res = await masterApi.deleteUser(u.id);
                        toast.success(res.message);
                        void loadAll();
                      }}
                      trigger={
                        <Button
                          size="sm"
                          variant="ghost"
                          className="rounded-full text-destructive"
                        >
                          Delete
                        </Button>
                      }
                    />
                  </div>
                )}
              </div>
            ))}
        </div>
      </section>

      {/* Onboard Business Modal */}
      <DialogModal
        open={onboardOpen}
        onOpenChange={setOnboardOpen}
        title="Onboard New Business Tenant"
      >
        <form onSubmit={handleOnboard} className="space-y-4">
          <div>
            <Label htmlFor="ob-name">Business Name</Label>
            <Input
              id="ob-name"
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="mt-1.5"
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="ob-cat">Category (13 Industry Templates)</Label>
              <Select
                id="ob-cat"
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className="mt-1.5"
              >
                {BROWSE_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="ob-city">City</Label>
              <Input
                id="ob-city"
                value={form.city}
                onChange={(e) => setForm({ ...form, city: e.target.value })}
                className="mt-1.5"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="ob-fname">Admin First Name</Label>
              <Input
                id="ob-fname"
                required
                value={form.adminFirstName}
                onChange={(e) => setForm({ ...form, adminFirstName: e.target.value })}
                className="mt-1.5"
              />
            </div>
            <div>
              <Label htmlFor="ob-sname">Admin Surname</Label>
              <Input
                id="ob-sname"
                required
                value={form.adminSurname}
                onChange={(e) => setForm({ ...form, adminSurname: e.target.value })}
                className="mt-1.5"
              />
            </div>
          </div>

          <div>
            <Label htmlFor="ob-email">Admin Email</Label>
            <Input
              id="ob-email"
              type="email"
              required
              value={form.adminEmail}
              onChange={(e) => setForm({ ...form, adminEmail: e.target.value })}
              className="mt-1.5"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setOnboardOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'Onboarding…' : 'Onboard Business'}
            </Button>
          </div>
        </form>
      </DialogModal>

      {/* Temporary Password Reveal Modal */}
      <DialogModal
        open={Boolean(tempPasswordModal)}
        onOpenChange={() => setTempPasswordModal(null)}
        title="Business Tenant Onboarded"
        footer={
          <Button onClick={() => setTempPasswordModal(null)}>Done</Button>
        }
      >
        {tempPasswordModal && (
          <div className="space-y-3 text-sm">
            <p className="text-muted-foreground">
              Share these temporary credentials with the business administrator. They will be
              prompted to choose a new password on first login.
            </p>
            <div className="rounded-xl bg-secondary p-4 font-mono text-xs">
              <p>
                <strong>Email:</strong> {tempPasswordModal.email}
              </p>
              <p className="mt-1">
                <strong>Temporary Password:</strong> {tempPasswordModal.password}
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                navigator.clipboard.writeText(tempPasswordModal.password);
                toast.success('Temporary password copied.');
              }}
            >
              <Copy className="mr-1.5 h-3.5 w-3.5" /> Copy password
            </Button>
          </div>
        )}
      </DialogModal>
    </div>
  );
}
