<img src="public/icon.svg" width="64" height="64" alt="">

# PrecioReal SV

Rastreador personal de precios para tiendas en línea de El Salvador. Guarda el historial de cada producto, avisa por WhatsApp o push cuando baja de precio y detecta **ofertas falsas** (precios inflados antes de una "rebaja", o un precio "antes" que nunca existió).

**Producción:** https://precioreal-sv.netlify.app

## Tiendas soportadas

| Tienda | Cómo se lee el precio | Historial en Internet Archive |
| --- | --- | --- |
| Siman (`sv.siman.com`) | API pública de VTEX | Sí, si hay capturas |
| Walmart (`walmart.com.sv`) | API pública de VTEX | Sí, si hay capturas |
| La Curacao (`lacuracaonline.com/elsalvador`) | HTML de Magento (UA "honesto": rechazan los UA de Chrome falsos) | Sí, si hay capturas |
| Almacenes Tropigas (`almacenestropigas.com.sv`) | HTML de Magento (igual que Curacao) | Sí, si hay capturas |
| Omnisport (`omnisport.com`) | Meta `product:price:amount` y precio "Regular" tachado | Sí (buena cobertura) |
| PriceSmart (`pricesmart.com/es-sv`) | API `/api/ct/getProduct` (club 67 de SV) | No |
| Almacenes Prado (`prado.com.sv`) | JSON-LD (ListPrice / SalePrice) | Sí, si hay capturas |
| Office Depot (`officedepot.com.sv`) | `#priceData` | Sí, si hay capturas |
| Cualquier otra | JSON-LD, Open Graph o microdatos | Sí, si hay capturas |

Si una tienda no se puede leer, puedes guardar el producto igual y registrar precios a mano.

## Arquitectura

- **Frontend:** Vite + React (SPA instalable como PWA, con share target en Android). En `src/`.
- **API:** una función de Netlify (`netlify/functions/api.mts`) en `/api/*`.
- **Datos:** Netlify Blobs (`pt-products`, `pt-history`, `pt-meta`). No hay que configurar ninguna base de datos.
- **Revisión diaria:** `scheduler.mts` corre a las 0, 6, 12 y 18 h UTC y lanza `worker-background.mts` (función en segundo plano de hasta 15 min). Cada enlace se revisa si su última revisión tiene más de 20 h; si falló, se reintenta a las 5 h.
- **Historial pasado:** al agregar un producto, el worker busca capturas en Wayback Machine (CDX API, máximo 1 por semana en 24 meses) y las procesa con el mismo parser de la tienda.
- **Alertas:** `shared/alerts.ts`. Bajada de $X o de X% (respecto al precio al crear la alerta, que se reajusta tras cada aviso o si el precio sube), precio objetivo, nuevo mínimo histórico y regreso de stock.
- **Veredicto de oferta:** `shared/analysis.ts`. Compara el precio actual con la mediana de 90 días, el mínimo histórico y el precio "antes" que muestra la tienda.
- **Notificaciones:** panel en la app, WhatsApp vía [CallMeBot](https://www.callmebot.com/blog/free-api-whatsapp-messages/) (se configura desde Ajustes) y Web Push (las llaves VAPID se generan solas y se guardan en Blobs).

## Variables de entorno (Netlify)

- `APP_PASSWORD`: contraseña para entrar a la app.
- `SESSION_SECRET`: secreto para firmar la cookie de sesión.

Para cambiar la contraseña: `netlify env:set APP_PASSWORD "nueva"` y luego `netlify deploy --prod --build`.

## Desarrollo

```bash
pnpm install
pnpm test                 # parsers (con fixtures reales), análisis y alertas
pnpm typecheck
npx tsx scripts/probe.ts  # prueba los scrapers en vivo contra las tiendas
npx tsx scripts/probe-wayback.ts <url>   # prueba la importación de Internet Archive
netlify dev               # app + funciones en local
netlify deploy --prod --build
```
