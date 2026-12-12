import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { signOut, useAuth } from './auth';
import { Avatar, Icon, Spinner, Toasts } from './components/bits';
import { useMe } from './me';
import type { Me } from './api';
import { findUrl, navigate, toast, useLocation } from './util';
import { AddProduct } from './views/AddProduct';
import { Invite, Login, NewPassword, Recover } from './views/Auth';
import { Home } from './views/Home';
import { Landing } from './views/Landing';
import { Notifications } from './views/Notifications';
import { ProductDetail } from './views/ProductDetail';
import { Settings } from './views/Settings';

/** Pages anyone can open. Everything else needs an account. */
function PublicRoutes({ loc }: { loc: string }) {
  const url = new URL(loc, location.origin);
  const path = url.pathname;
  if (path === '/') return <Landing />;
  if (path === '/recuperar') return <Recover />;
  if (path === '/invitacion') return <Invite />;
  // /entrar, or any app page opened while logged out (comes back to it after logging in).
  const next = path === '/entrar' ? url.searchParams.get('next') ?? undefined : loc;
  return <Login next={next} />;
}

export function App() {
  const loc = useLocation();
  const user = useAuth();
  const [unread, setUnread] = useState(0);
  const me = useMe(user ? user.id : undefined);

  const refreshUnread = useCallback(() => {
    api.notifications().then((n) => setUnread(n.filter((x) => !x.read).length)).catch(() => {});
  }, []);
  useEffect(() => {
    if (!user) return;
    refreshUnread();
    const onVis = () => document.visibilityState === 'visible' && refreshUnread();
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [user, refreshUnread, loc]);

  // Logged-in people don't need the public pages.
  const path = new URL(loc, location.origin).pathname;
  useEffect(() => {
    if (user && ['/entrar', '/recuperar', '/invitacion'].includes(path)) navigate('/', { replace: true });
  }, [user, path]);

  if (user === undefined)
    return (
      <div className="boot">
        <Spinner />
      </div>
    );
  if (!user) return <PublicRoutes loc={loc} />;
  if (path === '/nueva-contrasena') return <NewPassword />;

  const url = new URL(loc, location.origin);
  let view;
  let tab: 'home' | 'add' | 'notifs' | 'settings' | null = null;
  const pm = path.match(/^\/p\/([\w-]+)/);
  if (pm) view = <ProductDetail key={pm[1]} id={pm[1]} />;
  else if (path === '/agregar' || path === '/share') {
    // Web Share Target sends ?url= / ?text= / ?title=
    const shared = url.searchParams.get('url') || findUrl(url.searchParams.get('text')) || findUrl(url.searchParams.get('title'));
    view = (
      <AddProduct
        key={loc}
        initialUrl={shared}
        intoProductId={url.searchParams.get('into')}
        manual={!shared && url.searchParams.get('modo') === 'sin-sitio'}
      />
    );
    tab = 'add';
  } else if (path === '/notificaciones') {
    view = <Notifications onRead={refreshUnread} />;
    tab = 'notifs';
  } else if (path === '/ajustes') {
    view = <Settings email={user.email} uid={user.id} onLogout={() => signOut().catch((e) => toast((e as Error).message, 'err'))} />;
    tab = 'settings';
  } else {
    view = <Home account={<AccountButton me={me} email={user.email} />} />;
    tab = 'home';
  }

  const go = (to: string) => (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    if (path !== to || url.search) navigate(to);
    else window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const showTabbar = tab === 'home' || tab === 'notifs';
  const accountName = me?.name ?? null;

  return (
    <div className={`shell${pm ? ' at-detail' : ''}${showTabbar ? ' with-tabbar' : ''}`}>
      <nav className="sidenav" aria-label="Principal">
        <a href="/" className="brand" onClick={go('/')}>
          <img src="/icon.svg" alt="" width={30} height={30} />
          <span>PrecioReal</span>
        </a>
        <a href="/" className={tab === 'home' ? 'on' : ''} aria-current={tab === 'home' ? 'page' : undefined} onClick={go('/')}>
          {Icon.home} Productos
        </a>
        <a href="/agregar" className={tab === 'add' ? 'on' : ''} aria-current={tab === 'add' ? 'page' : undefined} onClick={go('/agregar')}>
          {Icon.plus} Agregar
        </a>
        <a href="/notificaciones" className={tab === 'notifs' ? 'on' : ''} aria-current={tab === 'notifs' ? 'page' : undefined} onClick={go('/notificaciones')}>
          {Icon.bell} Avisos {unread > 0 && <span className="badge">{unread}</span>}
        </a>
        <a
          href="/ajustes"
          className={`sidenav-account${tab === 'settings' ? ' on' : ''}`}
          aria-current={tab === 'settings' ? 'page' : undefined}
          onClick={go('/ajustes')}
        >
          <Avatar name={accountName} email={user.email} src={me?.avatar} size={28} />
          <span className="sidenav-account-name">{accountName ?? 'Cuenta y ajustes'}</span>
        </a>
      </nav>
      <main>{view}</main>
      {showTabbar && (
        <>
          {/* Desenfoque progresivo detrás de la barra: el contenido se disuelve en lugar de cortarse. */}
          <div className="bottom-blur" aria-hidden>
            <i />
            <i />
            <i />
            <i />
            <i />
          </div>
          <nav className="tabbar" aria-label="Principal">
            <a href="/" className={tab === 'home' ? 'on' : ''} aria-current={tab === 'home' ? 'page' : undefined} onClick={go('/')}>
              {Icon.home}
              <span>Productos</span>
            </a>
            <a href="/agregar" className="fab" onClick={go('/agregar')} aria-label="Agregar producto">
              {Icon.plus}
            </a>
            <a href="/notificaciones" className={tab === 'notifs' ? 'on' : ''} aria-current={tab === 'notifs' ? 'page' : undefined} onClick={go('/notificaciones')}>
              <span className="icon-wrap">
                {Icon.bell}
                {unread > 0 && <span className="badge">{unread > 9 ? '9+' : unread}</span>}
              </span>
              <span>Avisos</span>
              {unread > 0 && <span className="sr-only">, {unread} sin leer</span>}
            </a>
          </nav>
        </>
      )}
      <Toasts />
    </div>
  );
}

/** Top-right of the product list: the person's photo or initials, opens account and settings. */
function AccountButton({ me, email }: { me: Me | null; email?: string }) {
  return (
    <a
      href="/ajustes"
      className="account-btn"
      aria-label="Cuenta y ajustes"
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        navigate('/ajustes');
      }}
    >
      <Avatar name={me?.name} email={me?.email ?? email} src={me?.avatar} size={44} />
    </a>
  );
}
