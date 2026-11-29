import { useEffect } from 'react';
import { api } from '../api';
import { Empty, Spinner } from '../components/bits';
import { ago, navigate, useAsync } from '../util';

export function Notifications({ onRead }: { onRead: () => void }) {
  const { data, loading, reload } = useAsync(() => api.notifications(), []);

  useEffect(() => {
    if (data?.some((n) => !n.read)) {
      const t = setTimeout(() => api.markRead().then(onRead), 1500);
      return () => clearTimeout(t);
    }
  }, [data, onRead]);

  return (
    <div className="page narrow">
      <header className="page-head">
        <h1>Notificaciones</h1>
        {data && data.length > 0 && (
          <button
            className="btn btn-ghost sm"
            onClick={async () => {
              if (!confirm('¿Borrar todas las notificaciones?')) return;
              await api.clearNotifications();
              reload();
              onRead();
            }}
          >
            Limpiar
          </button>
        )}
      </header>
      {loading && !data && <Spinner label="Cargando…" />}
      {data && data.length === 0 && <Empty title="Todo tranquilo">Aquí aparecerán las alertas de bajadas de precio.</Empty>}
      <ul className="notifs">
        {data?.map((n) => (
          <li key={n.id} className={`notif ${n.read ? '' : 'unread'} kind-${n.kind}`}>
            <button className="notif-btn" onClick={() => n.url && navigate(n.url)} disabled={!n.url}>
              <div className="notif-title">{n.title}</div>
              <div className="notif-body">{n.body}</div>
              <div className="notif-time">{ago(n.createdAt)}</div>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
