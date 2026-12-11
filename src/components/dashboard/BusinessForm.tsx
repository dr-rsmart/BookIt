/**
 * Business Profile Form (`MP` in Base44)
 * --------------------------------------
 * Used for both initial business creation ("List your business")
 * and editing in `/dashboard/profile`.
 */

import { useState, type FormEvent } from 'react';
import { Loader2, Lock, Sparkles } from 'lucide-react';
import {
  Button,
  Input,
  Select,
  Textarea,
  Label,
  Switch,
  WorkingHoursEditor,
  ImageUpload,
} from '../ui';
import {
  CATEGORY_TEMPLATES,
  EDITABLE_TERMINOLOGY_KEYS,
  resolveCategoryTemplate,
  applyBusinessTerminology,
  defaultWorkingHours,
} from '../../lib/utils';
import { CategoryTemplatePickerModal } from './CategoryTemplatePicker';
import { uploadsApi, apiAssetUrl } from '../../services/api';
import { toast } from 'sonner';
import type {
  ProviderRecord,
  WorkingHoursDay,
  BookingAddonSelection,
  ProviderResource,
} from '../../../contracts';

/** Booking questions whose choices each category's owner can set. */
const INTAKE_QUESTIONS_BY_TEMPLATE: Record<
  string,
  Array<{ key: string; label: string; placeholder: string }>
> = {
  'Sport Facilities': [{ key: 'sport_type', label: 'Sports you offer', placeholder: 'e.g. Padel, Tennis' }],
  Tuition: [
    { key: 'subject', label: 'Subjects', placeholder: 'e.g. Mathematics, Physical Sciences' },
    { key: 'academic_level', label: 'Levels', placeholder: 'e.g. Grade 10–12, University' },
  ],
  'Home & Trade Services': [
    { key: 'trade_category', label: 'Service types', placeholder: 'e.g. Plumbing, Geyser repair' },
  ],
  'Professional Consultations': [
    { key: 'practice_area', label: 'Practice areas', placeholder: 'e.g. Tax, Estate planning' },
  ],
  'Catering & Events': [
    { key: 'event_type', label: 'Event types', placeholder: 'e.g. Wedding, Corporate lunch' },
    { key: 'service_style', label: 'Service styles', placeholder: 'e.g. Buffet, Plated' },
  ],
  'Venues & Spaces': [
    { key: 'hire_duration', label: 'Hire options', placeholder: 'e.g. Half-day, Full-day' },
    { key: 'room_layout', label: 'Seating layouts', placeholder: 'e.g. Boardroom, Theatre' },
  ],
};

const DEFAULT_VALUES = {
  name: '',
  category: 'Hair, Beauty & Wellness',
  template_id: 'Hair, Beauty & Wellness',
  tagline: '',
  about: '',
  phone: '',
  email: '',
  website: '',
  street: '',
  city: '',
  postcode: '',
  country: 'South Africa',
  cover_image: '',
};

export default function BusinessForm({
  initial,
  submitLabel = 'Save changes',
  allowCategorySelect = false,
  onCoverImageChange,
  onSubmit,
}: {
  initial?: Partial<ProviderRecord> | null;
  submitLabel?: string;
  allowCategorySelect?: boolean;
  onCoverImageChange?: (url: string) => void | Promise<void>;
  onSubmit: (data: Partial<ProviderRecord>) => Promise<void>;
}) {
  const [fields, setFields] = useState(() => {
    const initCat = initial?.category ?? DEFAULT_VALUES.category;
    const resolvedTpl = resolveCategoryTemplate(initCat, initial?.template_id);
    return {
      name: initial?.name ?? DEFAULT_VALUES.name,
      category: initCat,
      template_id: resolvedTpl.id,
      tagline: initial?.tagline ?? DEFAULT_VALUES.tagline,
      about: initial?.about ?? DEFAULT_VALUES.about,
      phone: initial?.phone ?? DEFAULT_VALUES.phone,
      email: initial?.email ?? DEFAULT_VALUES.email,
      website: initial?.website ?? DEFAULT_VALUES.website,
      street: initial?.street ?? DEFAULT_VALUES.street,
      city: initial?.city ?? DEFAULT_VALUES.city,
      postcode: initial?.postcode ?? DEFAULT_VALUES.postcode,
      country: initial?.country ?? DEFAULT_VALUES.country,
      cover_image: initial?.cover_image ?? DEFAULT_VALUES.cover_image,
    };
  });

  const [workingHours, setWorkingHours] = useState<WorkingHoursDay[]>(
    initial?.working_hours?.length ? initial.working_hours : defaultWorkingHours(),
  );
  const [requireBookingApproval, setRequireBookingApproval] = useState<boolean>(
    Boolean(initial?.require_booking_approval),
  );
  const [autoCompleteBookings, setAutoCompleteBookings] = useState<boolean>(
    initial?.auto_complete_bookings !== false,
  );
  const [reminderMinutesBefore, setReminderMinutesBefore] = useState<string>(
    String(initial?.reminder_minutes_before ?? 1440),
  );
  const [bookingPolicy, setBookingPolicy] = useState<string>(initial?.booking_policy ?? '');
  const [cancellationPolicy, setCancellationPolicy] = useState<string>(
    initial?.cancellation_policy ?? '',
  );
  // Category-requirement settings: optional places, owner-defined extras, buffers,
  // restaurant reservation rules and automotive daily drop-off limits.
  const [resourcesEnabled, setResourcesEnabled] = useState(Boolean(initial?.resources_enabled));
  const [resources, setResources] = useState<ProviderResource[]>(initial?.resources ?? []);
  const [resourceLabel, setResourceLabel] = useState('');
  const [addons, setAddons] = useState<BookingAddonSelection[]>(initial?.addons ?? []);
  const [addonLabel, setAddonLabel] = useState('');
  const [addonPrice, setAddonPrice] = useState('');
  const [bufferMinutes, setBufferMinutes] = useState(String(initial?.booking_buffer_minutes ?? 0));
  const [reservationDuration, setReservationDuration] = useState(
    String(initial?.reservation_duration_minutes ?? 60),
  );
  const [seatingAreas, setSeatingAreas] = useState<string[]>(initial?.seating_areas ?? []);
  const [areaLabel, setAreaLabel] = useState('');
  const [menuPdfUrl, setMenuPdfUrl] = useState(initial?.menu_pdf_url ?? '');
  const [dailyVehicleLimit, setDailyVehicleLimit] = useState(String(initial?.daily_vehicle_limit ?? 0));
  const [dropOffStart, setDropOffStart] = useState(initial?.drop_off_window_start ?? '09:00');
  const [dropOffEnd, setDropOffEnd] = useState(initial?.drop_off_window_end ?? '11:00');
  // Owner-chosen labels and booking-question choices (customers see these, not template wording).
  const [terminology, setTerminology] = useState<Record<string, string>>(initial?.terminology ?? {});
  const [intakeOptions, setIntakeOptions] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(initial?.intake_options ?? {}).map(([k, v]) => [
        k,
        (v ?? []).length === 0 ? 'none' : (v ?? []).join(', '),
      ]),
    ),
  );
  const [saving, setSaving] = useState(false);

  const setField = (key: keyof typeof DEFAULT_VALUES, value: string) =>
    setFields((prev) => ({ ...prev, [key]: value }));

  const baseTemplate = resolveCategoryTemplate(fields.category, fields.template_id);
  const activeTemplate = applyBusinessTerminology(baseTemplate, {
    terminology,
    resources_enabled: resourcesEnabled,
    resources,
  });
  const TemplateIcon = activeTemplate.Icon;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload: Partial<ProviderRecord> = {
        ...fields,
        working_hours: workingHours,
        require_booking_approval: requireBookingApproval,
        auto_complete_bookings: autoCompleteBookings,
        reminder_minutes_before: Number(reminderMinutesBefore) || 1440,
        booking_policy: bookingPolicy,
        cancellation_policy: cancellationPolicy,
        resources_enabled: resourcesEnabled,
        resources: resources.filter((r) => r.label.trim()),
        addons: addons.filter((a) => a.label.trim()),
        seating_areas: seatingAreas.map((a) => a.trim()).filter(Boolean),
        booking_buffer_minutes: Number(bufferMinutes) || 0,
        reservation_duration_minutes: Number(reservationDuration) || 60,
        menu_pdf_url: menuPdfUrl,
        daily_vehicle_limit: Number(dailyVehicleLimit) || 0,
        drop_off_window_start: dropOffStart,
        drop_off_window_end: dropOffEnd,
        terminology: Object.fromEntries(
          Object.entries(terminology).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v),
        ),
        // Blank = keep the template suggestions; "none" = hide the question; else the owner's list.
        intake_options: Object.fromEntries(
          Object.entries(intakeOptions)
            .filter(([, v]) => v.trim() !== '')
            .map(([k, v]) => [
              k,
              v.trim().toLowerCase() === 'none'
                ? []
                : v.split(',').map((x) => x.trim()).filter(Boolean),
            ]),
        ),
      };
      if (!allowCategorySelect && initial?.id) {
        delete payload.category;
        delete payload.template_id;
      }
      await onSubmit(payload);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6 sm:space-y-8">
      <section className="space-y-4 rounded-3xl border border-primary/25 bg-primary/[0.03] p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.2em] text-primary">
              <Sparkles className="h-3.5 w-3.5" />
              Assigned category template
            </div>
            <p className="mt-1 text-xs text-muted-foreground sm:text-sm">
              {allowCategorySelect
                ? 'Booking page, terminology & workspace adapt to your business type.'
                : 'Categories are pre-set by Platform Master accounts based on your pricing tier. Request a Master administrator to change your category.'}
            </p>
          </div>
          {allowCategorySelect ? (
            <CategoryTemplatePickerModal
              currentCategory={fields.category}
              currentTemplateId={fields.template_id}
              onSelectTemplate={(tpl) => {
                setFields((prev) => ({
                  ...prev,
                  template_id: tpl.id,
                  category: tpl.id,
                }));
              }}
              trigger={
                <Button type="button" variant="outline" size="sm" className="rounded-full gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-primary" />
                  Choose from 13 templates
                </Button>
              }
            />
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary/70 px-3 py-1 text-xs font-medium text-muted-foreground">
              <Lock className="h-3.5 w-3.5 text-primary" />
              Master-managed
            </span>
          )}
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-2xl border border-border bg-card p-4 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground">
              <TemplateIcon className="h-5 w-5" />
            </span>
            <div>
              <p className="font-display text-base font-semibold text-foreground">
                {activeTemplate.title}
              </p>
              <p className="text-xs text-muted-foreground">{activeTemplate.subtitle}</p>
              <p className="mt-1.5 text-xs font-medium text-foreground/80">
                {activeTemplate.terminologyPills.join(' · ')}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {activeTemplate.featureChips.map((chip) => (
              <span
                key={chip}
                className="rounded-full border border-primary/25 bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium text-primary"
              >
                {chip}
              </span>
            ))}
          </div>
        </div>
      </section>

      <section className="space-y-4 rounded-3xl border border-border bg-card p-5 sm:p-6">
        <h2 className="font-display text-lg text-foreground">The basics</h2>
        <div>
          <Label htmlFor="name">Business name</Label>
          <Input
            id="name"
            required
            value={fields.name}
            onChange={(e) => setField('name', e.target.value)}
            className="mt-2"
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="category">Category</Label>
            {allowCategorySelect ? (
              <Select
                id="category"
                value={activeTemplate.id}
                onChange={(e) => {
                  const newCat = e.target.value;
                  const resolved = resolveCategoryTemplate(newCat, newCat);
                  setFields((prev) => ({
                    ...prev,
                    category: resolved.id,
                    template_id: resolved.id,
                  }));
                }}
                className="mt-2"
              >
                {CATEGORY_TEMPLATES.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.title} — {tpl.subtitle}
                  </option>
                ))}
              </Select>
            ) : (
              <div className="mt-2 flex h-11 items-center justify-between rounded-md border border-input bg-secondary/40 px-3 py-1.5 text-sm text-muted-foreground sm:h-9">
                <span className="truncate font-medium text-foreground">{activeTemplate.title}</span>
                <span className="ml-2 inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                  <Lock className="h-3 w-3" /> Set by Master
                </span>
              </div>
            )}
          </div>
          <div>
            <Label htmlFor="phone">Phone</Label>
            <Input
              id="phone"
              value={fields.phone}
              onChange={(e) => setField('phone', e.target.value)}
              className="mt-2"
            />
          </div>
        </div>
        <div>
          <Label htmlFor="tagline">Short tagline</Label>
          <Input
            id="tagline"
            value={fields.tagline}
            onChange={(e) => setField('tagline', e.target.value)}
            placeholder="What makes your place worth visiting"
            className="mt-2"
          />
        </div>
        <div>
          <Label htmlFor="about">About</Label>
          <Textarea
            id="about"
            rows={4}
            value={fields.about}
            onChange={(e) => setField('about', e.target.value)}
            className="mt-2"
          />
        </div>
        <ImageUpload
          label="Cover photo"
          value={fields.cover_image}
          onChange={(url) => {
            setField('cover_image', url);
            if (onCoverImageChange) {
              void onCoverImageChange(url);
            }
          }}
        />
      </section>

      <section className="space-y-4 rounded-3xl border border-border bg-card p-5 sm:p-6">
        <h2 className="font-display text-lg text-foreground">Where to find you</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Label htmlFor="street">Street address</Label>
            <Input
              id="street"
              value={fields.street}
              onChange={(e) => setField('street', e.target.value)}
              className="mt-2"
            />
          </div>
          <div>
            <Label htmlFor="city">City</Label>
            <Input
              id="city"
              value={fields.city}
              onChange={(e) => setField('city', e.target.value)}
              className="mt-2"
            />
          </div>
          <div>
            <Label htmlFor="postcode">Postcode</Label>
            <Input
              id="postcode"
              value={fields.postcode}
              onChange={(e) => setField('postcode', e.target.value)}
              className="mt-2"
            />
          </div>
          <div>
            <Label htmlFor="country">Country</Label>
            <Input
              id="country"
              value={fields.country}
              onChange={(e) => setField('country', e.target.value)}
              className="mt-2"
            />
          </div>
          <div>
            <Label htmlFor="email">Contact email</Label>
            <Input
              id="email"
              value={fields.email}
              onChange={(e) => setField('email', e.target.value)}
              className="mt-2"
            />
          </div>
          <div className="sm:col-span-2">
            <Label htmlFor="website">Website</Label>
            <Input
              id="website"
              value={fields.website}
              onChange={(e) => setField('website', e.target.value)}
              className="mt-2"
            />
          </div>
        </div>
      </section>

      <section className="space-y-4 rounded-3xl border border-border bg-card p-5 sm:p-6">
        <h2 className="font-display text-lg text-foreground">
          Booking confirmation, reminders & policies
        </h2>
        <div className="flex items-center justify-between gap-4 rounded-2xl border border-border p-4">
          <div>
            <p className="text-sm font-medium text-foreground">
              Require manual booking confirmation
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              When enabled, new customer bookings arrive as Pending until you approve them.
              Customers receive a notification on approval or cancellation.
            </p>
          </div>
          <Switch
            checked={requireBookingApproval}
            onCheckedChange={setRequireBookingApproval}
          />
        </div>

        <div className="flex items-center justify-between gap-4 rounded-2xl border border-border p-4">
          <div>
            <p className="text-sm font-medium text-foreground">
              Auto-complete past confirmed bookings
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Turn off if you prefer to manually mark each appointment as Completed or No Show.
            </p>
          </div>
          <Switch
            checked={autoCompleteBookings}
            onCheckedChange={setAutoCompleteBookings}
          />
        </div>

        <div>
          <Label htmlFor="reminder-freq">Customer reminder lead time</Label>
          <Select
            id="reminder-freq"
            value={reminderMinutesBefore}
            onChange={(e) => setReminderMinutesBefore(e.target.value)}
            className="mt-2"
          >
            <option value="60">1 hour before appointment</option>
            <option value="120">2 hours before appointment</option>
            <option value="360">6 hours before appointment</option>
            <option value="720">12 hours before appointment</option>
            <option value="1440">24 hours (1 day) before appointment</option>
            <option value="2880">48 hours (2 days) before appointment</option>
          </Select>
        </div>

        <div>
          <Label htmlFor="booking-policy">Booking policy</Label>
          <Textarea
            id="booking-policy"
            rows={3}
            value={bookingPolicy}
            onChange={(e) => setBookingPolicy(e.target.value)}
            placeholder="e.g. Please arrive 10 minutes before your appointment…"
            className="mt-2"
          />
        </div>

        <div>
          <Label htmlFor="cancellation-policy">Cancellation & no-show policy</Label>
          <Textarea
            id="cancellation-policy"
            rows={3}
            value={cancellationPolicy}
            onChange={(e) => setCancellationPolicy(e.target.value)}
            placeholder="e.g. Please cancel at least 24 hours in advance so we can offer your slot to another client…"
            className="mt-2"
          />
        </div>
      </section>

      <section className="space-y-4 rounded-3xl border border-border bg-card p-5 sm:p-6">
        <h2 className="font-display text-lg text-foreground">Places, extras & booking rules</h2>

        <div className="flex items-center justify-between gap-4 rounded-2xl border border-border p-4">
          <div>
            <p className="text-sm font-medium text-foreground">
              Manage {activeTemplate.terminology.resourcePlural.toLowerCase()}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Optional. Add, rename or remove your own places — nothing is created for you.
            </p>
          </div>
          <Switch checked={resourcesEnabled} onCheckedChange={setResourcesEnabled} />
        </div>

        {resourcesEnabled && (
          <div className="space-y-2 rounded-2xl border border-border p-4">
            <Label>Your {activeTemplate.terminology.resourcePlural.toLowerCase()}</Label>
            {resources.map((res, idx) => (
              <div key={res.id} className="flex items-center gap-2">
                <Input
                  value={res.label}
                  onChange={(e) =>
                    setResources((prev) => prev.map((r, i) => (i === idx ? { ...r, label: e.target.value } : r)))
                  }
                />
                <Button type="button" variant="ghost" size="sm" onClick={() => setResources((prev) => prev.filter((_, i) => i !== idx))}>
                  Remove
                </Button>
              </div>
            ))}
            <div className="flex items-center gap-2">
              <Input
                value={resourceLabel}
                placeholder={'e.g. ' + activeTemplate.terminology.resourceSingular + ' name'}
                onChange={(e) => setResourceLabel(e.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const label = resourceLabel.trim();
                  if (!label) return;
                  setResources((prev) => [...prev, { id: 'res-' + Date.now() + '-' + prev.length, label }]);
                  setResourceLabel('');
                }}
              >
                Add
              </Button>
            </div>
          </div>
        )}

        <div className="space-y-2 rounded-2xl border border-border p-4">
          <Label>Paid extras (optional)</Label>
          <p className="text-xs text-muted-foreground">
            Customers only see an extras question when you list extras here. You set the name and price.
          </p>
          {addons.map((a, idx) => (
            <div key={a.id} className="flex items-center gap-2">
              <Input value={a.label} onChange={(e) => setAddons((prev) => prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)))} />
              <Input type="number" min="0" className="w-28" value={a.price} onChange={(e) => setAddons((prev) => prev.map((x, i) => (i === idx ? { ...x, price: Number(e.target.value) || 0 } : x)))} />
              <Button type="button" variant="ghost" size="sm" onClick={() => setAddons((prev) => prev.filter((_, i) => i !== idx))}>Remove</Button>
            </div>
          ))}
          <div className="flex items-center gap-2">
            <Input value={addonLabel} placeholder="Extra name" onChange={(e) => setAddonLabel(e.target.value)} />
            <Input type="number" min="0" className="w-28" placeholder="ZAR" value={addonPrice} onChange={(e) => setAddonPrice(e.target.value)} />
            <Button type="button" variant="outline" onClick={() => {
              const label = addonLabel.trim();
              if (!label) return;
              setAddons((prev) => [...prev, { id: 'addon-' + Date.now() + '-' + prev.length, label, price: Math.max(0, Number(addonPrice) || 0) }]);
              setAddonLabel(''); setAddonPrice('');
            }}>Add</Button>
          </div>
        </div>

        <div>
          <Label htmlFor="booking-buffer">Buffer after each booking (minutes)</Label>
          <Select id="booking-buffer" value={bufferMinutes} onChange={(e) => setBufferMinutes(e.target.value)} className="mt-2">
            <option value="0">No buffer</option>
            <option value="5">5 minutes</option>
            <option value="10">10 minutes</option>
            <option value="15">15 minutes</option>
            <option value="30">30 minutes</option>
            <option value="45">45 minutes</option>
            <option value="60">60 minutes</option>
          </Select>
          <p className="mt-1 text-xs text-muted-foreground">
            Blocked time after each appointment for staff, customer and manual bookings. The appointment still shows its real end time.
          </p>
        </div>

        {activeTemplate.id === 'Restaurants & Cafes' && (
          <>
            <div>
              <Label htmlFor="res-duration">Reservation length (minutes)</Label>
              <Input id="res-duration" type="number" min="15" step="15" value={reservationDuration} onChange={(e) => setReservationDuration(e.target.value)} className="mt-2" />
            </div>
            <div className="space-y-2 rounded-2xl border border-border p-4">
              <Label>Preferred seating areas (optional)</Label>
              <p className="text-xs text-muted-foreground">Shown to customers as a preference only — requests are not guaranteed.</p>
              {seatingAreas.map((area, idx) => (
                <div key={area + idx} className="flex items-center gap-2">
                  <Input value={area} onChange={(e) => setSeatingAreas((prev) => prev.map((x, i) => (i === idx ? e.target.value : x)))} />
                  <Button type="button" variant="ghost" size="sm" onClick={() => setSeatingAreas((prev) => prev.filter((_, i) => i !== idx))}>Remove</Button>
                </div>
              ))}
              <div className="flex items-center gap-2">
                <Input value={areaLabel} placeholder="e.g. Courtyard" onChange={(e) => setAreaLabel(e.target.value)} />
                <Button type="button" variant="outline" onClick={() => { const v = areaLabel.trim(); if (!v) return; setSeatingAreas((prev) => [...prev, v]); setAreaLabel(''); }}>Add</Button>
              </div>
            </div>
            <div>
              <Label htmlFor="menu-pdf-file">Upload menu PDF</Label>
              <Input
                id="menu-pdf-file"
                type="file"
                accept="application/pdf"
                className="mt-2"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  if (f.type && f.type !== 'application/pdf') {
                    toast.error('Please choose a PDF file.');
                    return;
                  }
                  if (f.size > 7 * 1024 * 1024) {
                    toast.error('The menu PDF must be smaller than 7 MB.');
                    return;
                  }
                  try {
                    const res = await uploadsApi.uploadFile(f);
                    setMenuPdfUrl(res.file_url);
                    toast.success('Menu PDF ready — save to publish it.');
                  } catch (err: any) {
                    toast.error(err?.message || 'Could not upload the PDF');
                  }
                }}
              />
              {menuPdfUrl && !/^https:\/\//i.test(menuPdfUrl) && (
                <div className="mt-2 flex items-center gap-3 text-xs text-muted-foreground">
                  <span>{menuPdfUrl.startsWith('data:') ? 'New PDF selected.' : 'Menu PDF uploaded.'}</span>
                  {!menuPdfUrl.startsWith('data:') && (
                    <a href={apiAssetUrl(menuPdfUrl)} target="_blank" rel="noreferrer" className="text-primary underline">
                      View current menu
                    </a>
                  )}
                  <button type="button" className="text-destructive underline" onClick={() => setMenuPdfUrl('')}>
                    Remove
                  </button>
                </div>
              )}
              <Label htmlFor="menu-pdf" className="mt-3 block">…or link to a menu (https)</Label>
              <Input
                id="menu-pdf"
                value={/^https:\/\//i.test(menuPdfUrl) ? menuPdfUrl : ''}
                onChange={(e) => setMenuPdfUrl(e.target.value)}
                placeholder="https://…/menu.pdf"
                className="mt-2"
              />
              <p className="mt-1 text-xs text-muted-foreground">Shown as "View menu" on your public page above reviews.</p>
            </div>
          </>
        )}

        {activeTemplate.id === 'Automotive' && (
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <Label htmlFor="vehicle-limit">Vehicles per day (0 = unlimited)</Label>
              <Input id="vehicle-limit" type="number" min="0" value={dailyVehicleLimit} onChange={(e) => setDailyVehicleLimit(e.target.value)} className="mt-2" />
            </div>
            <div>
              <Label htmlFor="dropoff-start">Drop-off from</Label>
              <Input id="dropoff-start" type="time" value={dropOffStart} onChange={(e) => setDropOffStart(e.target.value)} className="mt-2" />
            </div>
            <div>
              <Label htmlFor="dropoff-end">Drop-off until</Label>
              <Input id="dropoff-end" type="time" value={dropOffEnd} onChange={(e) => setDropOffEnd(e.target.value)} className="mt-2" />
            </div>
          </div>
        )}
      </section>

      <section className="space-y-4 rounded-3xl border border-border bg-card p-5 sm:p-6">
        <div>
          <h2 className="font-display text-lg text-foreground">Your wording</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Optional. Rename what customers see — e.g. “Barber” instead of “
            {baseTemplate.terminology.teamSingular}”. Leave blank to keep the suggestion.
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {EDITABLE_TERMINOLOGY_KEYS.map(({ key, label }) => (
            <div key={key}>
              <Label htmlFor={'term-' + key}>{label}</Label>
              <Input
                id={'term-' + key}
                value={terminology[key] ?? ''}
                placeholder={baseTemplate.terminology[key]}
                onChange={(e) => setTerminology((prev) => ({ ...prev, [key]: e.target.value }))}
                className="mt-1.5"
              />
            </div>
          ))}
        </div>

        {(INTAKE_QUESTIONS_BY_TEMPLATE[activeTemplate.id] ?? []).length > 0 && (
          <div className="space-y-3 border-t border-border/60 pt-4">
            <div>
              <p className="text-sm font-medium text-foreground">Booking question choices</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Comma-separated. Customers choose from your list; type “none” to hide a question.
              </p>
            </div>
            {(INTAKE_QUESTIONS_BY_TEMPLATE[activeTemplate.id] ?? []).map(({ key, label, placeholder }) => (
              <div key={key}>
                <Label htmlFor={'intake-' + key}>{label}</Label>
                <Input
                  id={'intake-' + key}
                  value={intakeOptions[key] ?? ''}
                  placeholder={placeholder}
                  onChange={(e) => setIntakeOptions((prev) => ({ ...prev, [key]: e.target.value }))}
                  className="mt-1.5"
                />
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-4 rounded-3xl border border-border bg-card p-5 sm:p-6">
        <h2 className="font-display text-lg text-foreground">Working hours</h2>
        <WorkingHoursEditor value={workingHours} onChange={setWorkingHours} />
      </section>

      <div className="flex justify-end">
        <Button type="submit" size="lg" className="w-full rounded-full sm:w-auto" disabled={saving}>
          {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
