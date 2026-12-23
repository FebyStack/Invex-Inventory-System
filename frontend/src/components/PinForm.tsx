import { useState, type FormEvent } from 'react';
import { apiJson } from '@/lib/api';
import { ErrorText } from '@/components/Modal';
import PasswordField from '@/components/PasswordField';

/** Sets the PIN for shared iPads. `path`: whose, `/auth/pin` or `/users/:id/pin`. */
export default function PinForm({ path, onSaved }: { path: string; onSaved: () => void }) {
  const [pin, setPin] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true); setError('');
    try {
      await apiJson(path, { method: 'PUT', body: JSON.stringify({ pin }) });
      setPin('');
      onSaved();
    } catch (err: any) { setError(err.message); }
    setSaving(false);
  }
  return (
    <form onSubmit={submit}>
      <ErrorText message={error} />
      <PasswordField id="new_pin" label="New PIN" digits={4} value={pin} onChange={setPin} autoComplete="off" hint="4 digits. Not 0000, 1234 or four times the same digit." />
      <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={saving}>{saving ? 'Saving…' : 'Save PIN'}</button>
    </form>
  );
}
