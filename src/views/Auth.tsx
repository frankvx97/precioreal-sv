import { type FormEvent, type ReactNode, useState } from 'react';
import { MIN_PASSWORD, authMessage, finishInvite, pendingInvite, sendRecovery, setPassword, signIn } from '../auth';
import { Spinner, Toasts } from '../components/bits';
import { navigate, toast } from '../util';

const go = (to: string) => (e: React.MouseEvent) => {
  e.preventDefault();
  navigate(to);
};

function AuthCard({ title, sub, children, footer }: { title: string; sub?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="login">
      <div className="auth-wrap">
        <a href="/" className="auth-brand" onClick={go('/')}>
          <img src="/icon.svg" alt="" width={36} height={36} />
          <span>PrecioReal</span>
        </a>
        <div className="card login-card">
          <h1>{title}</h1>
          {sub && <p className="sub">{sub}</p>}
          {children}
        </div>
        {footer && <div className="auth-footer">{footer}</div>}
      </div>
      <Toasts />
    </div>
  );
}

/** Runs an async form action with a busy flag and the error as a toast. */
function useSubmit() {
  const [busy, setBusy] = useState(false);
  const submit = (fn: () => Promise<void>) => async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toast(authMessage(err), 'err');
    } finally {
      setBusy(false);
    }
  };
  return { busy, submit };
}

function PasswordFields({ pw, setPw, pw2, setPw2 }: { pw: string; setPw: (s: string) => void; pw2: string; setPw2: (s: string) => void }) {
  return (
    <>
      <label className="label" htmlFor="pw">Contraseña nueva</label>
      <input id="pw" className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" minLength={MIN_PASSWORD} required autoFocus />
      <label className="label" htmlFor="pw2">Repítela</label>
      <input id="pw2" className="input" type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" required />
      <p className="hint">Mínimo {MIN_PASSWORD} caracteres.</p>
    </>
  );
}

function checkPasswords(pw: string, pw2: string) {
  if (pw.length < MIN_PASSWORD) throw new Error(`La contraseña debe tener al menos ${MIN_PASSWORD} caracteres.`);
  if (pw !== pw2) throw new Error('Las contraseñas no coinciden.');
}

export function Login({ next }: { next?: string }) {
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const { busy, submit } = useSubmit();
  return (
    <AuthCard
      title="Entrar"
      sub="Con el correo y la contraseña de tu cuenta."
      footer={
        <>
          ¿Te invitaron y aún no tienes contraseña?{' '}
          <a href="/invitacion" onClick={go('/invitacion')}>
            Tengo una invitación
          </a>
        </>
      }
    >
      <form
        className="form auth-form"
        onSubmit={submit(async () => {
          await signIn(email, pw);
          navigate(next && next.startsWith('/') && !next.startsWith('//') ? next : '/', { replace: true });
        })}
      >
        <label className="label" htmlFor="email">Correo</label>
        <input id="email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required autoFocus />
        <label className="label" htmlFor="password">Contraseña</label>
        <input id="password" className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" required />
        <button className="btn btn-primary block" disabled={busy || !email || !pw}>
          {busy ? <Spinner /> : 'Entrar'}
        </button>
        <a href="/recuperar" className="auth-link" onClick={go('/recuperar')}>
          ¿Olvidaste tu contraseña?
        </a>
      </form>
    </AuthCard>
  );
}

export function Recover() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const { busy, submit } = useSubmit();
  return (
    <AuthCard
      title="Recuperar contraseña"
      sub={sent ? undefined : 'Te enviaremos un enlace para crear una contraseña nueva.'}
      footer={
        <a href="/entrar" onClick={go('/entrar')}>
          Volver a entrar
        </a>
      }
    >
      {sent ? (
        <div className="callout auth-form">
          Si hay una cuenta con <b>{email}</b>, te llegará un correo en unos minutos. Abre el enlace desde este mismo dispositivo. Revisa también la carpeta de spam.
        </div>
      ) : (
        <form
          className="form auth-form"
          onSubmit={submit(async () => {
            await sendRecovery(email);
            setSent(true);
          })}
        >
          <label className="label" htmlFor="email">Correo</label>
          <input id="email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required autoFocus />
          <button className="btn btn-primary block" disabled={busy || !email}>
            {busy ? <Spinner /> : 'Enviar enlace'}
          </button>
        </form>
      )}
    </AuthCard>
  );
}

/** "Tengo una invitación": explains the flow, or, after opening the invite link, creates the password. */
export function Invite() {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const { busy, submit } = useSubmit();
  const hasToken = !!pendingInvite();

  if (!hasToken)
    return (
      <AuthCard
        title="Tengo una invitación"
        sub="PrecioReal funciona solo por invitación."
        footer={
          <>
            ¿Ya creaste tu contraseña?{' '}
            <a href="/entrar" onClick={go('/entrar')}>
              Entrar
            </a>
          </>
        }
      >
        <ol className="steps auth-form">
          <li>Busca en tu correo el mensaje de invitación a PrecioReal (puede estar en spam o promociones).</li>
          <li>Toca el enlace para aceptar la invitación. Te traerá de vuelta aquí.</li>
          <li>Crea tu contraseña y listo: entrarás a tu cuenta.</li>
        </ol>
        <p className="hint">¿No tienes invitación? Pídesela a quien administra PrecioReal.</p>
      </AuthCard>
    );

  return (
    <AuthCard title="Crea tu contraseña" sub="Último paso para activar tu cuenta.">
      <form
        className="form auth-form"
        onSubmit={submit(async () => {
          checkPasswords(pw, pw2);
          await finishInvite(pw);
          toast('¡Bienvenido a PrecioReal!');
          navigate('/', { replace: true });
        })}
      >
        <PasswordFields pw={pw} setPw={setPw} pw2={pw2} setPw2={setPw2} />
        <button className="btn btn-primary block" disabled={busy || !pw || !pw2}>
          {busy ? <Spinner /> : 'Activar mi cuenta'}
        </button>
      </form>
    </AuthCard>
  );
}

/** After opening a password-reset link (the person is logged in by the link). */
export function NewPassword() {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const { busy, submit } = useSubmit();
  return (
    <AuthCard title="Contraseña nueva" sub="Elige la contraseña que usarás para entrar.">
      <form
        className="form auth-form"
        onSubmit={submit(async () => {
          checkPasswords(pw, pw2);
          await setPassword(pw);
          toast('Contraseña actualizada');
          navigate('/', { replace: true });
        })}
      >
        <PasswordFields pw={pw} setPw={setPw} pw2={pw2} setPw2={setPw2} />
        <button className="btn btn-primary block" disabled={busy || !pw || !pw2}>
          {busy ? <Spinner /> : 'Guardar contraseña'}
        </button>
      </form>
    </AuthCard>
  );
}

/** Password change from Ajustes. */
export function ChangePassword() {
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const { busy, submit } = useSubmit();
  if (!open)
    return (
      <button className="btn btn-ghost" onClick={() => setOpen(true)}>
        Cambiar contraseña
      </button>
    );
  return (
    <form
      className="form"
      onSubmit={submit(async () => {
        checkPasswords(pw, pw2);
        await setPassword(pw);
        toast('Contraseña actualizada');
        setOpen(false);
        setPw('');
        setPw2('');
      })}
    >
      <PasswordFields pw={pw} setPw={setPw} pw2={pw2} setPw2={setPw2} />
      <div className="row">
        <button className="btn btn-primary" disabled={busy || !pw || !pw2}>
          {busy ? <Spinner /> : 'Guardar'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
