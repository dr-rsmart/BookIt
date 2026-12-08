/**
 * Provider Dashboard Booking Card (`IP` in Base44)
 * ------------------------------------------------
 * Renders a booking in Today's schedule or the Bookings manager
 * with Confirm, Mark completed, Send reminder, and Cancel actions.
 */

import { useState } from 'react';
import { Check, CheckCircle2, Bell, Loader2, UserX, Flag, Mail } from 'lucide-react';
import { toast } from 'sonner';
import { bookingsApi, supportApi, type BookingRecord } from '../../services/api';
import { Badge, Button, ConfirmDialog, DialogModal, Label, Textarea } from '../ui';
import {
  cn,
  formatDateHuman,
  formatTime12,
  formatZAR,
  STATUS_BADGE_CLASSES,
  formatStatusLabel,
  formatBookingMetadataBadges,
  resolveCategoryTemplate,
  getBookingOperationalStage,
  type CategoryTemplateSpec,
} from '../../lib/utils';

export default function BookingRow({
  booking,
  template,
  onChange,
}: {
  booking: BookingRecord;
  template?: CategoryTemplateSpec;
  onChange: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState('');
  const [reporting, setReporting] = useState(false);
  const resolvedTemplate =
    template || resolveCategoryTemplate(String(booking.metadata?.template_id || ''), null);
  const metadataBadges = formatBookingMetadataBadges(booking.metadata);
  const currentStage = getBookingOperationalStage(booking, resolvedTemplate);

  const updateStage = async (stage: string) => {
    setBusy(true);
    try {
      const isFinal = stage === resolvedTemplate.operationalStages[3];
      await bookingsApi.update(booking.id, {
        ...(isFinal ? { status: 'completed' } : {}),
        metadata: {
          ...(booking.metadata || {}),
          template_id: resolvedTemplate.id,
          stage,
        },
      });
      toast.success(`Stage updated to "${stage}".`);
      onChange();
    } catch (err: any) {
      toast.error(err.message || 'Could not update stage');
    } finally {
      setBusy(false);
    }
  };

  const updateStatus = async (status: BookingRecord['status']) => {
    setBusy(true);
    try {
      await bookingsApi.update(booking.id, { status });
      toast.success(`Appointment marked as ${status}.`);
      onChange();
    } catch (err: any) {
      toast.error(err.message || 'Could not update booking');
    } finally {
      setBusy(false);
    }
  };

  const sendReminder = async () => {
    setBusy(true);
    try {
      await bookingsApi.sendReminder(booking.id);
      toast.success(`Reminder sent to ${booking.customer_name || booking.customer_email}.`);
      onChange();
    } catch {
      toast.error('Could not send the reminder');
    } finally {
      setBusy(false);
    }
  };

  const isActive = booking.status === 'pending' || booking.status === 'confirmed';

  const confirmAttendance = async () => {
    setBusy(true);
    try {
      await bookingsApi.confirmAttendance(booking.id);
      toast.success('Attendance confirmed — the customer has been notified.');
      onChange();
    } catch (err: any) {
      toast.error(err.message || 'Could not confirm attendance');
    } finally {
      setBusy(false);
    }
  };

  const markArrived = async () => {
    setBusy(true);
    try {
      await bookingsApi.markArrived(booking.id);
      toast.success('Customer marked as arrived.');
      onChange();
    } catch (err: any) {
      toast.error(err.message || 'Could not mark arrival');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-2xl border border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-foreground">
            {booking.customer_name || booking.customer_email}
          </p>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {booking.service_name}
            {booking.professional_name ? ` · ${booking.professional_name}` : ''}
          </p>
        </div>
        <Badge variant="outline" className={STATUS_BADGE_CLASSES[booking.status]}>
          {formatStatusLabel(booking.status)}
        </Badge>
      </div>

      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
        <span>
          {formatDateHuman(booking.date)} · {formatTime12(booking.start_time)}–
          {formatTime12(booking.end_time)}
        </span>
        {booking.customer_phone && <span>{booking.customer_phone}</span>}
        {formatZAR(booking.price) && (
          <span className="font-medium text-foreground">{formatZAR(booking.price)}</span>
        )}
        {booking.reminder_sent_at && <span className="text-primary/80">Reminder sent</span>}
      </div>

      {metadataBadges.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {metadataBadges.map((b, idx) => (
            <span
              key={`${b.label}-${idx}`}
              className={cn(
                'rounded-full border px-2.5 py-0.5 text-[11px] font-medium',
                b.highlight
                  ? 'border-primary/30 bg-primary/10 text-primary'
                  : 'border-border bg-secondary/50 text-muted-foreground',
              )}
            >
              {b.label}
            </span>
          ))}
        </div>
      )}

      {isActive && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-muted-foreground">Stage:</span>
          {resolvedTemplate.operationalStages.map((stage) => (
            <button
              key={stage}
              type="button"
              disabled={busy}
              onClick={() => void updateStage(stage)}
              className={cn(
                'rounded-full border px-2.5 py-0.5 text-[11px] transition',
                currentStage === stage
                  ? 'border-primary bg-primary text-primary-foreground font-medium'
                  : 'border-border bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground',
              )}
            >
              {stage}
            </button>
          ))}
        </div>
      )}

      {booking.notes && (
        <p className="mt-3 rounded-xl bg-secondary/60 p-3 text-sm text-muted-foreground">
          {booking.notes}
        </p>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        {booking.status === 'pending' && (
          <Button
            size="sm"
            className="rounded-full"
            disabled={busy}
            onClick={() => updateStatus('confirmed')}
          >
            <Check className="mr-1.5 h-3.5 w-3.5" /> Confirm
          </Button>
        )}
        {booking.status === 'confirmed' && (
          <Button
            size="sm"
            variant="outline"
            className="rounded-full"
            disabled={busy}
            onClick={confirmAttendance}
          >
            <Check className="mr-1.5 h-3.5 w-3.5" /> Confirm attendance
          </Button>
        )}
        {isActive && (
          <Button
            size="sm"
            variant="outline"
            className="rounded-full"
            disabled={busy}
            onClick={markArrived}
          >
            <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" /> Arrived
          </Button>
        )}
        {isActive && (
          <Button
            size="sm"
            variant="outline"
            className="rounded-full"
            disabled={busy}
            onClick={() => updateStatus('completed')}
          >
            <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" /> Mark completed
          </Button>
        )}
        {isActive && (
          <Button
            size="sm"
            variant="outline"
            className="rounded-full"
            disabled={busy}
            onClick={sendReminder}
          >
            {busy ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <Bell className="mr-1.5 h-3.5 w-3.5" />
            )}
            Send reminder
          </Button>
        )}
        {isActive && (
          <Button
            size="sm"
            variant="outline"
            className="rounded-full"
            disabled={busy}
            onClick={() => updateStatus('no_show')}
          >
            <UserX className="mr-1.5 h-3.5 w-3.5" /> No show
          </Button>
        )}
        {isActive && (
          <ConfirmDialog
            title="Cancel this appointment?"
            description={`${booking.customer_name || 'The customer'} will lose the slot and it opens up again.`}
            confirmLabel="Cancel appointment"
            onConfirm={() => updateStatus('cancelled')}
            trigger={
              <Button
                size="sm"
                variant="ghost"
                className="rounded-full text-muted-foreground hover:text-destructive"
              >
                Cancel
              </Button>
            }
          />
        )}
        <Button
          size="sm"
          variant="ghost"
          className="rounded-full text-muted-foreground hover:text-destructive"
          onClick={() => {
            setReportReason('');
            setReportOpen(true);
          }}
        >
          <Flag className="mr-1.5 h-3.5 w-3.5" /> Report user
        </Button>
      </div>

      <DialogModal
        open={reportOpen}
        onOpenChange={setReportOpen}
        title={`Report ${booking.customer_name || booking.customer_email || 'Customer'}`}
        footer={
          <>
            <a
              href={`mailto:support@bookit.co.za?subject=${encodeURIComponent(
                `Bad User Report: ${booking.customer_email || booking.customer_name}`,
              )}&body=${encodeURIComponent(
                `Business: ${booking.provider_name}\nCustomer: ${booking.customer_name} (${booking.customer_email})\nBooking ID: ${booking.id}\nReason: ${reportReason}`,
              )}`}
              className="inline-flex h-9 items-center justify-center rounded-md border border-input px-3 text-xs font-medium text-foreground hover:bg-accent"
            >
              <Mail className="mr-1.5 h-3.5 w-3.5" /> Email BookIt! Support
            </a>
            <Button
              type="button"
              variant="destructive"
              disabled={reporting || reportReason.trim().length < 3}
              onClick={async () => {
                setReporting(true);
                try {
                  const res = await supportApi.createTicket({
                    type: 'report_user',
                    email: booking.customer_email || 'report@bookit.co.za',
                    name: booking.customer_name,
                    provider_id: booking.provider_id,
                    target_user_id: booking.customer_id || undefined,
                    booking_id: booking.id,
                    message: `Reported customer ${booking.customer_name} (${booking.customer_email}) on booking ${booking.id}: ${reportReason.trim()}`,
                  });
                  toast.success(res.message);
                  setReportOpen(false);
                } catch (err: any) {
                  toast.error(err.message || 'Could not submit user report');
                } finally {
                  setReporting(false);
                }
              }}
            >
              {reporting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Submit report
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-sm">
          <p className="text-xs text-muted-foreground">
            Report repeated no-shows, abusive behaviour, or fraudulent bookings. Our team will
            review and block or delete the user’s account.
          </p>
          <div>
            <Label htmlFor={`rep-${booking.id}`}>Reason for reporting</Label>
            <Textarea
              id={`rep-${booking.id}`}
              rows={3}
              value={reportReason}
              onChange={(e) => setReportReason(e.target.value)}
              placeholder="e.g. Repeated no-shows without notice, abusive messages…"
              className="mt-1.5"
            />
          </div>
        </div>
      </DialogModal>
    </div>
  );
}
