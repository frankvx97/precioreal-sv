<img src="public/icon.svg" width="64" height="64" alt="">

# PrecioReal SV

Rastreador personal de precios para tiendas en línea de El Salvador. Guarda el historial de cada producto, avisa por WhatsApp o push cuando baja de precio y detecta **ofertas falsas** (precios inflados antes de una "rebaja", o un precio "antes" que nunca existió).

**Producción:** https://precioreal-sv.netlify.app

## Tiendas soportadas

| Tienda | Cómo se lee el precio | Historial en Internet Archive |
| --- | --- | --- |
| Siman (`sv.siman.com`) | API pública de VTEX (por el host de la cuenta, `siman.vtexcommercestable.com.br`, si Incapsula bloquea) | Sí, si hay capturas |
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
- **Revisión automática (`shared/schedule.ts`):** `scheduler.mts` corre a las 0, 6, 12 y 18 h UTC y lanza `worker-background.mts` (función en segundo plano de hasta 15 min). Cada producto tiene su frecuencia: diaria, cada N días, semanal, cada N semanas, mensual, cada N meses (meses de calendario) o solo manual; si no tiene una propia usa la predeterminada de Ajustes (diaria). Un enlace se revisa cuando faltan menos de 4 h para su próxima revisión (así "diario" sigue siendo una vez al día); si falló, se reintenta a las 5 h sin importar la frecuencia.
- **Refrescar precio:** el botón del detalle (`POST /api/products/:id/refresh`, opcionalmente con `listingIds`) abre de nuevo el enlace de cada tienda y compara con el precio guardado: sin cambios, bajó, subió, se agotó, volvió o error. El resultado queda en `product.lastCheck` y las últimas 40 revisiones (manuales y automáticas) en `checks:<id>` de `pt-meta`.
- **Búsqueda al agregar (`server/jobs.ts`):** al agregar un producto, la API crea un registro de progreso (`job:<id>` en `pt-meta`) y lanza el worker, que corre tres pasos y la UI muestra su avance:
  1. **Datos de la tienda** (`server/signals.ts`): fecha de alta y campañas con fecha de Siman (colecciones VTEX tipo `271126 - SV BLACK FRIDAY`), fecha de alta de PriceSmart, y la fecha de la foto (`Last-Modified`) para el resto. Sirven para avisar de publicaciones recientes con un precio "antes".
  2. **Otras tiendas** (`server/search/`, `server/market.ts`): busca el mismo modelo/SKU en 8 tiendas salvadoreñas y en Best Buy y Walmart de EE.UU.; el resultado se guarda en `scan:<id>`.
  3. **Historial pasado** (`server/wayback.ts`): capturas de Wayback Machine (CDX API, máximo 1 por semana en 24 meses) de la URL exacta y de cualquier URL de la tienda que contenga el SKU o el código de modelo; se procesan con el mismo parser de la tienda. Si el índice no responde, queda como error reintentable.
- **Enlaces externos:** comparadores salvadoreños con historial diario (Qué precio tiene, Joolia) y tiendas de EE.UU. Solo enlaces: sus términos no permiten reutilizar sus datos.
- **Alertas:** `shared/alerts.ts`. Bajada de $X o de X% (respecto al precio al crear la alerta, que se reajusta tras cada aviso o si el precio sube), precio objetivo, nuevo mínimo histórico, regreso de stock y cualquier cambio de precio (en cualquier tienda del producto).
- **Veredicto de oferta:** `shared/analysis.ts`. Compara el precio actual con la mediana de 90 días, el mínimo histórico y el precio "antes" que muestra la tienda.
- **Notificaciones:** panel en la app, WhatsApp vía [CallMeBot](https://www.callmebot.com/blog/free-api-whatsapp-messages/) (se configura desde Ajustes) y Web Push (las llaves VAPID se generan solas y se guardan en Blobs).

## Variables de entorno (Netlify)

- `APP_PASSWORD`: contraseña para entrar a la app.
- `SESSION_SECRET`: secreto para firmar la cookie de sesión.
- `BESTBUY_API_KEY` (opcional): usa la API oficial de Best Buy para la referencia de EE.UU. en vez de leer su página de búsqueda.

Para cambiar la contraseña: `netlify env:set APP_PASSWORD "nueva"` y luego `netlify deploy --prod --build`.

## Desarrollo

```bash
pnpm install
pnpm test                 # parsers (con fixtures reales), análisis y alertas
pnpm typecheck
npx tsx scripts/probe.ts  # prueba los scrapers en vivo contra las tiendas
npx tsx scripts/probe-wayback.ts <url> [n] [título]   # importación de Internet Archive (URL + SKU/modelo)
node --experimental-strip-types scripts/probe-search.ts "<título>" [sku] [--sv|--us]   # búsqueda en otras tiendas
netlify dev               # app + funciones en local
netlify deploy --prod --build
```
