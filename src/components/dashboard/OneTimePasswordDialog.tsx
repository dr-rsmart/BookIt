/**
 * One-Time Password Reveal Dialog
 * -------------------------------
 * Shows a server-generated temporary password exactly once so the business
 * owner can hand it to a staff member. The password is never stored client-side;
 * closing the dialog discards it. The staff member must change it on first login.
 */

import { Copy, KeyRound } from 'lucide-react';
import { toast } from 'sonner';
import { Button, DialogModal } from '../ui';

export interface OneTimeCredential {
  name: string;
  email: string;
  password: string;
}

export default function OneTimePasswordDialog({
  credential,
  onClose,
}: {
  credential: OneTimeCredential | null;
  onClose: () => void;
}) {
  return (
    <DialogModal
      open={Boolean(credential)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="One-time staff password"
      footer={<Button onClick={onClose}>I've shared it — close</Button>}
    >
      {credential && (
        <div className="space-y-3 text-sm">
          <p className="text-muted-foreground">
            Share this password with <strong className="text-foreground">{credential.name}</strong>{' '}
            privately. It is shown <strong className="text-foreground">only once</strong> and must
            be changed when they first sign in.
          </p>
          <div className="rounded-xl bg-secondary p-4 font-mono text-xs">
            <p>
              <strong>Email:</strong> {credential.email}
            </p>
            <p className="mt-1 flex items-center gap-1.5">
              <KeyRound className="h-3.5 w-3.5 text-primary" />
              <strong>Password:</strong>{' '}
              <span data-testid="one-time-password" className="select-all">
                {credential.password}
              </span>
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void navigator.clipboard
                ?.writeText(credential.password)
                .then(() => toast.success('Password copied.'))
                .catch(() => toast.error('Copy failed — select the password and copy it manually.'));
            }}
          >
            <Copy className="mr-1.5 h-3.5 w-3.5" /> Copy password
          </Button>
        </div>
      )}
    </DialogModal>
  );
}
