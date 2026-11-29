import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { Icon, Spinner, Toasts } from './components/bits';
import { findUrl, navigate, toast, useLocation } from './util';
import { AddProduct } from './views/AddProduct';
import { Home } from './views/Home';
import { Notifications } from './views/Notifications';
import { ProductDetail } from './views/ProductDetail';
import { Settings } from './views/Settings';

function Login({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="login">
      <form
        className="card login-card"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await api.login(pw);
            onDone();
          } catch (err) {
            toast((err as Error).message, 'err');
          } finally {
            setBusy(false);
          }
        }}
      >
        <img src="/icon.svg" alt="" width={56} height={56} />
        <h1>PrecioReal</h1>
        <p className="sub">Historial de precios y alertas para tiendas de El Salvador.</p>
        <input className="input" type="password" placeholder="Contraseña" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus autoComplete="current-password" />
        <button className="btn btn-primary block" disabled={busy || !pw}>
          {busy ? <Spinner /> : 'Entrar'}
        </button>
      </form>
      <Toasts />
    </div>
  );
}

export function App() {
  const loc = useLocation();
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    api.session().then((s) => setAuthed(s.authed)).catch(() => setAuthed(false));
    const onUnauth = () => setAuthed(false);
    window.addEventListener('pt:unauthorized', onUnauth);
    return () => window.removeEventListener('pt:unauthorized', onUnauth);
  }, []);

  const refreshUnread = useCallback(() => {
    api.notifications().then((n) => setUnread(n.filter((x) => !x.read).length)).catch(() => {});
  }, []);
  useEffect(() => {
    if (!authed) return;
    refreshUnread();
    const onVis = () => document.visibilityState === 'visible' && refreshUnread();
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [authed, refreshUnread, loc]);

  if (authed === null)
    return (
      <div className="boot">
        <Spinner />
      </div>
    );
  if (!authed) return <Login onDone={() => setAuthed(true)} />;

  const url = new URL(loc, location.origin);
  const path = url.pathname;
  let view;
  let tab: 'home' | 'add' | 'notifs' | 'settings' | null = null;
  const pm = path.match(/^\/p\/([\w-]+)/);
  if (pm) view = <ProductDetail key={pm[1]} id={pm[1]} />;
  else if (path === '/agregar' || path === '/share') {
    // Web Share Target sends ?url= / ?text= / ?title=
    const shared = url.searchParams.get('url') || findUrl(url.searchParams.get('text')) || findUrl(url.searchParams.get('title'));
    view = <AddProduct key={loc} initialUrl={shared} intoProductId={url.searchParams.get('into')} />;
    tab = 'add';
  } else if (path === '/notificaciones') {
    view = <Notifications onRead={refreshUnread} />;
    tab = 'notifs';
  } else if (path === '/ajustes') {
    view = <Settings onLogout={() => setAuthed(false)} />;
    tab = 'settings';
  } else {
    view = <Home />;
    tab = 'home';
  }

  const go = (to: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    navigate(to);
  };

  return (
    <div className="shell">
      <nav className="sidenav" aria-label="Principal">
        <a href="/" className="brand" onClick={go('/')}>
          <img src="/icon.svg" alt="" width={30} height={30} />
          <span>PrecioReal</span>
        </a>
        <a href="/" className={tab === 'home' ? 'on' : ''} onClick={go('/')}>
          {Icon.home} Productos
        </a>
        <a href="/agregar" className={tab === 'add' ? 'on' : ''} onClick={go('/agregar')}>
          {Icon.plus} Agregar
        </a>
        <a href="/notificaciones" className={tab === 'notifs' ? 'on' : ''} onClick={go('/notificaciones')}>
          {Icon.bell} Notificaciones {unread > 0 && <span className="badge">{unread}</span>}
        </a>
        <a href="/ajustes" className={tab === 'settings' ? 'on' : ''} onClick={go('/ajustes')}>
          {Icon.gear} Ajustes
        </a>
      </nav>
      <main>{view}</main>
      <nav className="tabbar" aria-label="Principal">
        <a href="/" className={tab === 'home' ? 'on' : ''} onClick={go('/')}>
          {Icon.home}
          <span>Productos</span>
        </a>
        <a href="/agregar" className={`fab ${tab === 'add' ? 'on' : ''}`} onClick={go('/agregar')} aria-label="Agregar producto">
          {Icon.plus}
        </a>
        <a href="/notificaciones" className={tab === 'notifs' ? 'on' : ''} onClick={go('/notificaciones')}>
          <span className="icon-wrap">
            {Icon.bell}
            {unread > 0 && <span className="badge">{unread > 9 ? '9+' : unread}</span>}
          </span>
          <span>Avisos</span>
        </a>
        <a href="/ajustes" className={tab === 'settings' ? 'on' : ''} onClick={go('/ajustes')}>
          {Icon.gear}
          <span>Ajustes</span>
        </a>
      </nav>
      <Toasts />
    </div>
  );
}
