import { useEffect, useState } from 'react';
import { apiJson } from './api';

/**
 * Whether people can create their own account: closed when the backend signs in with Supabase Auth (super admins
 * create accounts in Users). null while loading; on error assume open, the server still decides on submit.
 */
export function useRegistrationOpen() {
  const [open, setOpen] = useState<boolean | null>(null);
  useEffect(() => {
    apiJson<any>('/auth/options').then((d) => setOpen(d.registration_open !== false)).catch(() => setOpen(true));
  }, []);
  return open;
}
