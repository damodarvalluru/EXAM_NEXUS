import { useState, type FormEvent } from 'react';
import { KeyRound, ShieldCheck } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { PageHeader } from '../../components/ui/DataState';
import { PasswordInput } from '../../components/ui/PasswordInput';
import { PASSWORD_REQUIREMENTS, PIN_MAX_LENGTH, PIN_REQUIREMENTS, isStrongPassword, isValidPin } from '@examnexus/shared';
import { useAuth } from '../auth/AuthProvider';

export function AdminCredentialsPage() {
  const { changeAdminCredentials } = useAuth();
  const navigate = useNavigate();
  const [currentSecret, setCurrentSecret] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPin, setNewPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const passwordValid = !newPassword || isStrongPassword(newPassword);
  const pinValid = !newPin || isValidPin(newPin);
  const canSubmit = Boolean(currentSecret && (newPassword || newPin)) && passwordValid && pinValid && !busy;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setError(null);
    setBusy(true);
    try {
      await changeAdminCredentials({
        currentSecret,
        ...(newPassword ? { newPassword } : {}),
        ...(newPin ? { newPin } : {}),
      });
      navigate('/admin/login', { replace: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Credential change failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Super Admin credentials"
        subtitle="Rotate the platform password and PIN. All existing sessions are revoked on success."
      />
      <Card title="Change credentials" subtitle="Verify with your current password or PIN">
        <div className="mb-5 flex items-start gap-2 rounded-lg border border-brand/30 bg-brand/10 p-3 text-xs text-brand">
          <ShieldCheck size={16} className="mt-0.5 shrink-0" />
          <p>New values are hashed by the backend with Argon2id. Leave a field blank to keep that credential unchanged.</p>
        </div>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <div>
            <label htmlFor="current-secret" className="mb-1 block text-xs font-medium">Current password or PIN</label>
            <PasswordInput
              id="current-secret"
              toggleLabel="current password or PIN"
              value={currentSecret}
              onChange={(event) => setCurrentSecret(event.target.value)}
              autoComplete="current-password"
              minLength={1}
            />
          </div>
          <div>
            <label htmlFor="new-password" className="mb-1 block text-xs font-medium">New password</label>
            <PasswordInput
              id="new-password"
              toggleLabel="new password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              autoComplete="new-password"
              minLength={12}
            />
            <p className="mt-1 text-xs text-muted">{PASSWORD_REQUIREMENTS.join(' · ')}</p>
          </div>
          <div>
            <label htmlFor="new-pin" className="mb-1 block text-xs font-medium">New PIN</label>
            <PasswordInput
              id="new-pin"
              toggleLabel="new PIN"
              inputMode="numeric"
              value={newPin}
              onChange={(event) =>
                setNewPin(event.target.value.replace(/\D/g, '').slice(0, PIN_MAX_LENGTH))
              }
              autoComplete="off"
              maxLength={PIN_MAX_LENGTH}
            />
            <p className="mt-1 text-xs text-muted">{PIN_REQUIREMENTS.join(' · ')}</p>
          </div>
          {error && <p className="text-xs text-danger">{error}</p>}
          <Button type="submit" className="w-full" disabled={!canSubmit}>
            <KeyRound size={15} className="mr-2" />
            {busy ? 'Updating…' : 'Update credentials'}
          </Button>
        </form>
      </Card>
    </div>
  );
}
