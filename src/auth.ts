import {
  AuthError,
  acceptInvite,
  getUser,
  handleAuthCallback,
  login,
  logout,
  onAuthChange,
  refreshSession,
  requestPasswordRecovery,
  updateUser,
  type User,
} from '@netlify/identity';
import { useEffect, useState } from 'react';
import { disablePush } from './push';
import { clearCache, navigate, toast } from './util';

export type { User };

/** Links from Identity emails arrive as `/#invite_token=…`, `#recovery_token=…`, `#confirmation_token=…`, etc. */
const AUTH_HASH = /^#(confirmation_token|recovery_token|invite_token|email_change_token|access_token)=/;
const INVITE_KEY = 'pr-invite-token';

export const MIN_PASSWORD = 8;

/** Identity (GoTrue) answers in English; these are the cases people actually hit. */
export function authMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const status = e instanceof AuthError ? e.status : undefined;
  if (/email not confirmed/i.test(msg)) return 'Aún no confirmas tu correo. Abre el enlace que te enviamos.';
  if (/invalid_grant|password invalid|no user found|invalid login/i.test(msg) || status === 400 || status === 401)
    return 'Correo o contraseña incorrectos.';
  if (/expired|invalid token|not found/i.test(msg) || status === 404) return 'El enlace ya no es válido o expiró. Pide uno nuevo.';
  if (/signups not allowed|signup.*disabled/i.test(msg) || status === 403) return 'El registro es solo por invitación.';
  if (/password/i.test(msg) && status === 422) return `La contraseña no es válida (mínimo ${MIN_PASSWORD} caracteres).`;
  if (status === 429) return 'Demasiados intentos. Espera unos minutos.';
  if (/fetch|network|failed to/i.test(msg)) return 'No se pudo conectar. Revisa tu conexión.';
  return msg || 'Algo salió mal. Inténtalo de nuevo.';
}

/** Processes a link from an Identity email (invite, password reset, email confirmation). */
async function handleEmailLink(): Promise<void> {
  if (!AUTH_HASH.test(location.hash)) return;
  try {
    const r = await handleAuthCallback();
    if (r?.type === 'invite' && r.token) {
      // Kept for the "create your password" form; out of the URL so it doesn't stay in the history.
      sessionStorage.setItem(INVITE_KEY, r.token);
      navigate('/invitacion', { replace: true });
    } else if (r?.type === 'recovery') {
      navigate('/nueva-contrasena', { replace: true });
    } else if (r?.type === 'confirmation') {
      toast('Correo confirmado');
      navigate('/', { replace: true });
    } else if (r?.type === 'email_change') {
      toast('Tu correo quedó actualizado');
      navigate('/ajustes', { replace: true });
    }
  } catch (e) {
    history.replaceState(history.state, '', location.pathname + location.search);
    toast(authMessage(e), 'err');
  }
}

/** `undefined` while loading, `null` when logged out. */
export function useAuth(): User | null | undefined {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    (async () => {
      await handleEmailLink();
      const u = await getUser();
      if (alive) setUser(u);
    })();
    const off = onAuthChange((_ev, u) => setUser(u));
    // The API said our session is no longer valid (expired and couldn't refresh, or revoked).
    const onUnauth = () => setUser(null);
    window.addEventListener('pt:unauthorized', onUnauth);
    return () => {
      alive = false;
      off();
      window.removeEventListener('pt:unauthorized', onUnauth);
    };
  }, []);
  return user;
}

/** Makes sure the access token in the `nf_jwt` cookie is fresh before calling the API (it lasts 1 hour). */
export async function freshToken(): Promise<void> {
  await refreshSession().catch(() => null);
}

export const signIn = (email: string, password: string) => login(email.trim(), password);

export async function signOut(): Promise<void> {
  // Stop this device from receiving the previous person's alerts.
  await disablePush().catch(() => {});
  await logout().catch(() => {});
  clearCache();
  navigate('/', { replace: true });
}

export const sendRecovery = (email: string) => requestPasswordRecovery(email.trim());
export const setPassword = (password: string) => updateUser({ password });

export const pendingInvite = () => sessionStorage.getItem(INVITE_KEY);
export async function finishInvite(password: string): Promise<User> {
  const token = pendingInvite();
  if (!token) throw new Error('Abre de nuevo el enlace de tu correo de invitación.');
  const u = await acceptInvite(token, password);
  sessionStorage.removeItem(INVITE_KEY);
  return u;
}
