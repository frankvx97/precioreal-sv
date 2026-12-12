import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { Avatar, Icon, Spinner } from '../components/bits';
import { patchMe, useMe } from '../me';
import type { Me } from '../api';
import { ScheduleEditor } from '../components/checks';
import { ChangePassword } from './Auth';
import { currentSubscription, disablePush, enablePush, isIOS, isStandalone, pushSupported } from '../push';
import { ago, navigate, toast, useAsync } from '../util';

const CALLMEBOT_URL = 'https://www.callmebot.com/blog/free-api-whatsapp-messages/';

export function Settings({ email, uid, onLogout }: { email?: string; uid: string; onLogout: () => void }) {
  const settings = useAsync(() => api.settings(), []);
  const meData = useMe(uid);
  const me = { data: meData };
  const stores = useAsync(() => api.stores(), []);
  const status = useAsync(() => api.status(), []);
  const [phone, setPhone] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [pushOn, setPushOn] = useState<boolean | null>(null);

  useEffect(() => {
    if (settings.data) {
      setPhone(settings.data.whatsappPhone || '+503');
      setApiKey(settings.data.callmebotApiKey);
    }
  }, [settings.data]);

  useEffect(() => {
    currentSubscription().then((s) => setPushOn(!!s));
  }, []);

  async function run(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(null);
    }
  }

  const s = settings.data;

  return (
    <div className="page narrow">
      <header className="page-head">
        <button className="icon-btn" onClick={() => (history.state?.i > 0 ? history.back() : navigate('/'))} aria-label="Volver">
          {Icon.back}
        </button>
        <h1>Cuenta y ajustes</h1>
      </header>

      <section className="card">
        <ProfileEditor me={meData} email={email} />
        <dl className="account">
          <dt>Correo</dt>
          <dd>{me.data?.email ?? email ?? '—'}</dd>
          {me.data && (
            <>
              <dt>Productos activos</dt>
              <dd>
                {me.data.usage.activeProducts}
                {!me.data.limits.exempt && ` de ${me.data.limits.maxProducts}`} · hasta {me.data.limits.exempt ? 'las que quieras' : me.data.limits.maxListings} tiendas por producto
              </dd>
              <dt>ID de usuario</dt>
              <dd className="account-id">
                <code>{me.data.id}</code>
                <button
                  className="link"
                  onClick={() =>
                    navigator.clipboard
                      .writeText(me.data!.id)
                      .then(() => toast('ID copiado'))
                      .catch(() => toast('No se pudo copiar', 'err'))
                  }
                >
                  Copiar
                </button>
              </dd>
            </>
          )}
        </dl>
        <p className="hint">Tus productos, alertas y ajustes son solo tuyos: ninguna otra cuenta puede verlos.</p>
        <div className="row">
          <ChangePassword />
        </div>
      </section>

      <section className="card">
        <div className="section-head">
          <h2>WhatsApp</h2>
          {s && (
            <label className="switch">
              <input
                type="checkbox"
                checked={s.whatsappEnabled}
                onChange={(e) =>
                  run('wa-toggle', async () => {
                    await api.saveSettings({ whatsappEnabled: e.target.checked });
                    settings.setData({ ...s, whatsappEnabled: e.target.checked });
                  })
                }
              />
              <span />
            </label>
          )}
        </div>
        <ol className="steps">
          <li>
            Abre la <a href={CALLMEBOT_URL} target="_blank" rel="noreferrer">página de CallMeBot</a> y guarda en tus contactos el número de WhatsApp que indica.
          </li>
          <li>
            Envíale por WhatsApp el mensaje: <code>I allow callmebot to send me messages</code>
          </li>
          <li>Te responderá con tu API key. Pégala abajo junto con tu número y toca «Probar».</li>
        </ol>
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            run('wa-save', async () => {
              await api.saveSettings({ whatsappPhone: phone, callmebotApiKey: apiKey, whatsappEnabled: true });
              await settings.reload();
              toast('WhatsApp guardado');
            });
          }}
        >
          <label className="label" htmlFor="phone">Tu número (con código de país)</label>
          <input id="phone" className="input" inputMode="tel" placeholder="+503 7xxx xxxx" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <label className="label" htmlFor="apikey">API key de CallMeBot</label>
          <input id="apikey" className="input" placeholder="123456" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" />
          <div className="row">
            <button className="btn btn-primary" disabled={busy === 'wa-save'}>
              {busy === 'wa-save' ? <Spinner /> : 'Guardar'}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={!s?.hasApiKey || busy === 'wa-test'}
              onClick={() =>
                run('wa-test', async () => {
                  const r = await api.testWhatsApp().catch((e) => ({ ok: false, detail: (e as Error).message }));
                  toast(r.ok ? 'Mensaje enviado. Revisa WhatsApp.' : `No se pudo enviar: ${r.detail}`, r.ok ? 'ok' : 'err');
                })
              }
            >
              {busy === 'wa-test' ? <Spinner /> : 'Probar'}
            </button>
          </div>
        </form>
        <p className="hint">CallMeBot es gratis y solo envía mensajes a tu propio número. Si un día deja de funcionar, igual verás las alertas aquí y por notificación push.</p>
      </section>

      <section className="card">
        <div className="section-head">
          <h2>Notificaciones push</h2>
        </div>
        {!pushSupported() ? (
          <p className="hint">
            {isIOS() && !isStandalone()
              ? 'En iPhone: toca Compartir → «Agregar a inicio», abre la app desde el ícono y vuelve aquí para activarlas.'
              : 'Este navegador no soporta notificaciones push.'}
          </p>
        ) : (
          <>
            <p className="hint">Recibe las alertas en este dispositivo aunque la app esté cerrada. Actívalo en cada teléfono o computadora que uses.</p>
            <div className="row">
              {pushOn ? (
                <button className="btn btn-ghost" disabled={busy === 'push'} onClick={() => run('push', async () => { await disablePush(); setPushOn(false); toast('Push desactivado en este dispositivo'); })}>
                  Desactivar en este dispositivo
                </button>
              ) : (
                <button className="btn btn-primary" disabled={busy === 'push'} onClick={() => run('push', async () => { await enablePush(); setPushOn(true); toast('Push activado en este dispositivo'); })}>
                  {busy === 'push' ? <Spinner /> : 'Activar en este dispositivo'}
                </button>
              )}
              {pushOn && (
                <button className="btn btn-ghost" disabled={busy === 'push-test'} onClick={() => run('push-test', async () => { const r = await api.testPush(); toast(`Enviado a ${r.sent} dispositivo(s)`); })}>
                  Probar
                </button>
              )}
            </div>
          </>
        )}
      </section>

      <section className="card">
        <h2>Revisión de precios</h2>
        <p className="hint">
          Frecuencia predeterminada: cada cuánto se abre el enlace de cada producto para ver si cambió el precio. Puedes cambiarla para un
          producto en particular desde su detalle (sección «Revisión automática»). Si una tienda falla, se reintenta a las pocas horas.
        </p>
        {s && (
          <ScheduleEditor
            value={s.defaultSchedule}
            disabled={busy === 'sched'}
            onChange={(defaultSchedule) =>
              run('sched', async () => {
                if (!defaultSchedule) return;
                await api.saveSettings({ defaultSchedule });
                settings.setData({ ...s, defaultSchedule });
                toast('Frecuencia guardada');
              })
            }
          />
        )}
        <p className="hint">
          Última revisión automática:{' '}
          {status.data?.cronLast ? `${ago(status.data.cronLast.at)} (${status.data.cronLast.checked} producto(s) revisados)` : 'todavía no ha corrido'}
        </p>
        {me.data && (
          <p className="hint">
            Para ahorrar recursos, las revisiones automáticas se pausan si pasas {me.data.limits.inactiveDays} días sin abrir la app; se reanudan
            solas cuando vuelves. «Revisar todo ahora» se puede usar cada{' '}
            {me.data.limits.checkAllCooldownMin >= 120 ? `${Math.round(me.data.limits.checkAllCooldownMin / 60)} horas` : `${me.data.limits.checkAllCooldownMin} minutos`}.
          </p>
        )}
        {s && (
          <label className="check">
            <input type="checkbox" checked={s.notifyErrors} onChange={(e) => run('err', async () => { await api.saveSettings({ notifyErrors: e.target.checked }); settings.setData({ ...s, notifyErrors: e.target.checked }); })} />
            Avisarme en la app si una tienda falla 3 veces seguidas
          </label>
        )}
        <div className="row">
          <button className="btn btn-ghost" disabled={busy === 'all'} onClick={() => run('all', async () => { const r = await api.checkAll(); toast(r.ok ? 'Revisión iniciada en segundo plano' : 'No se pudo iniciar', r.ok ? 'ok' : 'err'); })}>
            Revisar todo ahora
          </button>
          <a className="btn btn-ghost" href="/api/export" download>
            Exportar datos (JSON)
          </a>
        </div>
      </section>

      <section className="card">
        <h2>Tiendas soportadas</h2>
        <ul className="store-list">
          {stores.data?.map((st) => (
            <li key={st.id}>
              <a href={st.homepage} target="_blank" rel="noreferrer">{st.name}</a>
              <span className={`chip chip-sm ${st.supported === 'full' ? 'chip-good' : 'chip-neutral'}`}>{st.supported === 'full' ? 'Completo' : st.supported === 'partial' ? 'Parcial' : 'Genérico'}</span>
              {st.note && <small>{st.note}</small>}
            </li>
          ))}
        </ul>
        <p className="hint">Otras tiendas también funcionan si su página publica el precio en formato estándar (schema.org / Open Graph). Si no, puedes registrar precios manualmente.</p>
      </section>

      <section className="card">
        <h2>Instalar en el teléfono</h2>
        <p className="hint">
          <b>Android (Chrome):</b> menú ⋮ → «Instalar app». Luego podrás compartir enlaces directo a PrecioReal desde cualquier app.
          <br />
          <b>iPhone (Safari):</b> botón Compartir → «Agregar a inicio».
        </p>
      </section>

      <button className="btn btn-ghost block" onClick={onLogout}>
        Cerrar sesión
      </button>
    </div>
  );
}

/** Square crop, 192 px, JPEG: a few KB, enough for an avatar on any screen. */
async function avatarFromFile(file: File): Promise<string> {
  const bmp = await createImageBitmap(file);
  const side = Math.min(bmp.width, bmp.height);
  const size = 192;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, size, size);
  bmp.close();
  return c.toDataURL('image/jpeg', 0.82);
}

function ProfileEditor({ me, email }: { me: Me | null; email?: string }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<'name' | 'photo' | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => setName(me?.name ?? ''), [me?.name]);

  async function save(key: 'name' | 'photo', body: { name?: string | null; avatar?: string | null }, done: string) {
    setBusy(key);
    try {
      patchMe(await api.updateMe(body));
      toast(done);
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="profile">
      <div className="profile-photo">
        <Avatar name={me?.name} email={me?.email ?? email} src={me?.avatar} size={72} />
        <div className="profile-photo-actions">
          <button type="button" className="btn sm" disabled={busy === 'photo'} onClick={() => fileRef.current?.click()}>
            {busy === 'photo' ? <Spinner /> : me?.avatar ? 'Cambiar foto' : 'Subir foto'}
          </button>
          {me?.avatar && (
            <button type="button" className="btn btn-ghost sm" disabled={busy === 'photo'} onClick={() => save('photo', { avatar: null }, 'Foto quitada')}>
              Quitar
            </button>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              try {
                await save('photo', { avatar: await avatarFromFile(f) }, 'Foto guardada');
              } catch {
                toast('No se pudo leer esa imagen', 'err');
              }
            }}
          />
        </div>
      </div>
      <form
        className="profile-name"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() !== (me?.name ?? '')) save('name', { name: name.trim() || null }, 'Nombre guardado');
        }}
      >
        <label className="label" htmlFor="profile-name">
          Tu nombre
        </label>
        <div className="input-row">
          <input
            id="profile-name"
            className="input"
            autoComplete="name"
            maxLength={60}
            placeholder="Cómo quieres que te llamemos"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button className="btn" disabled={busy === 'name' || name.trim() === (me?.name ?? '')}>
            {busy === 'name' ? <Spinner /> : 'Guardar'}
          </button>
        </div>
        <p className="hint">Sin nombre, usamos las iniciales de tu correo.</p>
      </form>
    </div>
  );
}
