import type { ReactNode } from 'react';
import { Icon, Sparkline, Toasts, VerdictChip } from '../components/bits';
import { navigate } from '../util';

const go = (to: string) => (e: React.MouseEvent) => {
  e.preventDefault();
  navigate(to);
};

const STORES = ['Siman', 'Walmart', 'La Curacao', 'Tropigas', 'Omnisport', 'PriceSmart', 'Prado', 'Office Depot'];

const FEATURES: { icon: ReactNode; title: string; body: string }[] = [
  {
    icon: Icon.chart,
    title: 'Historial de cada precio',
    body: 'Guarda el producto una vez y PrecioReal lo revisa solo. Además trae precios pasados desde Internet Archive, para que no empieces de cero.',
  },
  {
    icon: Icon.tag,
    title: 'Detecta ofertas falsas',
    body: 'Compara el precio con su mediana de 90 días y su mínimo histórico. Te avisa si el precio «antes» nunca existió o si lo subieron justo antes de la rebaja.',
  },
  {
    icon: Icon.bell,
    title: 'Alertas por WhatsApp y push',
    body: 'Cuando baja cierto monto o porcentaje, llega a tu precio objetivo, marca un nuevo mínimo o vuelve a haber existencias.',
  },
  {
    icon: Icon.store,
    title: 'Compara tiendas',
    body: 'Busca el mismo modelo en otras tiendas de El Salvador y te muestra la referencia de precio en tiendas de EE. UU.',
  },
  {
    icon: Icon.phone,
    title: 'En tu teléfono',
    body: 'Instálala como app. En Android, comparte el enlace desde la tienda directo a PrecioReal.',
  },
  {
    icon: Icon.lock,
    title: 'Tu lista es tuya',
    body: 'Cada cuenta tiene sus propios productos, alertas y ajustes. Nadie más los ve. Las cuentas son solo por invitación.',
  },
];

// Illustrative numbers for the sample card (a price raised before a "sale").
const SAMPLE = [549, 549, 549, 549, 549, 549, 799, 799, 799, 799, 649, 649];

export function Landing() {
  return (
    <div className="landing">
      <header className="landing-nav">
        <a href="/" className="auth-brand" onClick={go('/')}>
          <img src="/icon.svg" alt="" width={32} height={32} />
          <span>PrecioReal</span>
        </a>
        <a href="/entrar" className="btn btn-ghost sm" onClick={go('/entrar')}>
          Entrar
        </a>
      </header>

      <section className="landing-hero">
        <div className="hero-copy">
          <p className="kicker">Rastreador de precios para El Salvador</p>
          <h1>¿Es oferta de verdad o solo lo parece?</h1>
          <p className="lead">
            Guarda productos de las tiendas en línea de El Salvador, mira cómo ha cambiado su precio y recibe un aviso cuando baje de verdad.
          </p>
          <div className="row hero-cta">
            <a href="/entrar" className="btn btn-primary" onClick={go('/entrar')}>
              Entrar
            </a>
            <a href="/invitacion" className="btn btn-ghost" onClick={go('/invitacion')}>
              Tengo una invitación
            </a>
          </div>
          <p className="hint">Solo por invitación.</p>
        </div>

        <div className="card hero-sample" aria-label="Ejemplo de producto en PrecioReal">
          <div className="sample-head">
            <div>
              <b>Smart TV 55" 4K</b>
              <small>Ejemplo · 3 tiendas</small>
            </div>
            <VerdictChip verdict="fake_sale" />
          </div>
          <div className="sample-price">
            <span className="price">$649</span>
            <s>$799</s>
          </div>
          <Sparkline values={SAMPLE} width={280} height={64} />
          <p className="hint">
            El precio «antes» ($799) solo duró unas semanas. Hace dos meses costaba <b>$549</b>.
          </p>
        </div>
      </section>

      <section className="landing-section">
        <h2>Qué hace</h2>
        <div className="feature-grid">
          {FEATURES.map((f) => (
            <article key={f.title} className="card feature">
              <span className="feature-icon" aria-hidden>
                {f.icon}
              </span>
              <h3>{f.title}</h3>
              <p>{f.body}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="landing-section">
        <h2>Cómo funciona</h2>
        <ol className="how">
          <li>
            <span>
              <b>Copia el enlace</b> del producto en la página de la tienda.
            </span>
          </li>
          <li>
            <span>
              <b>Pégalo en PrecioReal.</b> Lee el precio y busca su historial.
            </span>
          </li>
          <li>
            <span>
              <b>Elige tus alertas</b> y olvídate: te avisamos cuando valga la pena.
            </span>
          </li>
        </ol>
      </section>

      <section className="landing-section">
        <h2>Tiendas</h2>
        <ul className="store-chips">
          {STORES.map((s) => (
            <li key={s} className="chip chip-lg chip-neutral">
              {s}
            </li>
          ))}
          <li className="chip chip-lg chip-neutral">y otras con precio estándar</li>
        </ul>
      </section>

      <section className="card landing-final">
        <h2>¿Te invitaron?</h2>
        <p className="sub">Abre el enlace del correo de invitación para crear tu contraseña. Si ya la tienes, entra.</p>
        <div className="row">
          <a href="/entrar" className="btn btn-primary" onClick={go('/entrar')}>
            Entrar
          </a>
          <a href="/invitacion" className="btn btn-ghost" onClick={go('/invitacion')}>
            Tengo una invitación
          </a>
        </div>
      </section>

      <footer className="landing-foot">PrecioReal SV · Hecho en El Salvador</footer>
      <Toasts />
    </div>
  );
}
