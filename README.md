<img src="public/icon.svg" width="64" height="64" alt="">

# PrecioReal SV

Rastreador de precios para tiendas en línea de El Salvador, con cuentas por invitación (cada persona ve solo sus productos). Guarda el historial de cada producto, avisa por WhatsApp o push cuando baja de precio y detecta **ofertas falsas** (precios inflados antes de una "rebaja", o un precio "antes" que nunca existió).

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

### Tiendas sin sitio web (WhatsApp, Instagram, Facebook, Marketplace)

En «Agregar» (o «Sin sitio web» en el detalle de un producto) puedes registrar un vendedor que solo vende por redes:
nombre, enlace de contacto (WhatsApp, perfil o publicación), precio, precio regular y «válido hasta».

- Los datos se pueden leer de una foto o captura del afiche. La lectura corre en el navegador con
  [Tesseract.js](https://github.com/naptha/tesseract.js) (se descarga de jsDelivr la primera vez y queda en caché);
  la imagen no se sube ni se guarda, solo los datos que confirmas.
- Estas tiendas nunca se revisan solas ni se refrescan: actualizas su precio a mano o desde otra imagen.
- Cuando pasa la fecha de «válido hasta», la oferta deja de contar como mejor precio y la gráfica deja de mostrarla.

## Arquitectura

- **Frontend:** Vite + React (SPA instalable como PWA, con share target en Android). En `src/`.
- **API:** una función de Netlify (`netlify/functions/api.mts`) en `/api/*`.
- **Cuentas:** Netlify Identity con [`@netlify/identity`](https://www.npmjs.com/package/@netlify/identity), registro solo por invitación. El navegador inicia sesión y guarda el token (JWT) en la cookie `nf_jwt`; en cada request `server/auth.ts` obtiene a la persona con `getUser()`. Landing pública en `/`; entrar (`/entrar`), recuperar contraseña (`/recuperar`), aceptar invitación (`/invitacion`) y contraseña nueva (`/nueva-contrasena`). Los enlaces de los correos de Identity (`#invite_token=`, `#recovery_token=`, `#confirmation_token=`) se procesan en cualquier página.
- **Datos:** Netlify Blobs (`pt-products`, `pt-history`, `pt-meta`). No hay que configurar ninguna base de datos. Todas las llaves de una persona van bajo `<userId>/` (su id de Identity). Las rutas solo reciben un `UserDB` construido con el id del token, y las llaves se validan con una lista blanca de caracteres para que nada salga de esa carpeta. Solo quedan sin prefijo las llaves de la app: `vapid`, `cron-lock`, `worker-secret` y `migration-legacy`.
- **Revisión automática (`shared/schedule.ts`):** `scheduler.mts` corre a las 0, 6, 12 y 18 h UTC y lanza `worker-background.mts` (función en segundo plano de hasta 15 min), que recorre a todas las personas (las encuentra por las carpetas de `pt-products`) intercalando sus productos, cada uno con los ajustes, WhatsApp y push de su dueño. Se pausa a quien lleva 45 días sin abrir la app (se reanuda sola al volver). El backfill de Internet Archive en el cron tiene un tope de 2 min por corrida. Cada producto tiene su frecuencia: diaria, cada N días, semanal, cada N semanas, mensual, cada N meses (meses de calendario) o solo manual; si no tiene una propia usa la predeterminada de Ajustes (diaria). Un enlace se revisa cuando faltan menos de 4 h para su próxima revisión (así "diario" sigue siendo una vez al día); si falló, se reintenta a las 5 h sin importar la frecuencia.
- **Refrescar precio:** el botón del detalle (`POST /api/products/:id/refresh`, opcionalmente con `listingIds`) abre de nuevo el enlace de cada tienda y compara con el precio guardado: sin cambios, bajó, subió, se agotó, volvió o error. El resultado queda en `product.lastCheck` y las últimas 40 revisiones (manuales y automáticas) en `checks:<id>` de `pt-meta`.
- **Búsqueda al agregar (`server/jobs.ts`):** al agregar un producto, la API crea un registro de progreso (`job:<id>` en `pt-meta`) y lanza el worker, que corre tres pasos y la UI muestra su avance:
  1. **Datos de la tienda** (`server/signals.ts`): fecha de alta y campañas con fecha de Siman (colecciones VTEX tipo `271126 - SV BLACK FRIDAY`), fecha de alta de PriceSmart, y la fecha de la foto (`Last-Modified`) para el resto. Sirven para avisar de publicaciones recientes con un precio "antes".
  2. **Otras tiendas** (`server/search/`, `server/market.ts`): busca el mismo modelo/SKU en 8 tiendas salvadoreñas y en Best Buy y Walmart de EE.UU.; el resultado se guarda en `scan:<id>`.
  3. **Historial pasado** (`server/wayback.ts`): capturas de Wayback Machine (CDX API, máximo 1 por semana en 24 meses) de la URL exacta y de cualquier URL de la tienda que contenga el SKU o el código de modelo; se procesan con el mismo parser de la tienda. Si el índice no responde, queda como error reintentable.
- **Enlaces externos:** comparadores salvadoreños con historial diario (Qué precio tiene, Joolia) y tiendas de EE.UU. Solo enlaces: sus términos no permiten reutilizar sus datos.
- **Alertas:** `shared/alerts.ts`. Bajada de $X o de X% (respecto al precio al crear la alerta, que se reajusta tras cada aviso o si el precio sube), precio objetivo, nuevo mínimo histórico, regreso de stock y cualquier cambio de precio (en cualquier tienda del producto).
- **Veredicto de oferta:** `shared/analysis.ts`. Compara el precio actual con la mediana de 90 días, el mínimo histórico y el precio "antes" que muestra la tienda.
- **Notificaciones:** panel en la app, WhatsApp vía [CallMeBot](https://www.callmebot.com/blog/free-api-whatsapp-messages/) (se configura desde Ajustes) y Web Push (las llaves VAPID se generan solas y se guardan en Blobs).

## Cuentas y límites

Registro solo por invitación: en Netlify, **Project configuration → Identity → Registration → Invite only**, e invita desde **Identity → Invite users**. La persona abre el correo, crea su contraseña en `/invitacion` y entra.

Para que el plan Free alcance con varias personas, cada cuenta tiene límites (todos configurables con variables de entorno, en `server/limits.ts`):

| Variable | Predeterminado | Qué limita |
| --- | --- | --- |
| `MAX_PRODUCTS_PER_USER` | 25 | Productos activos (no archivados) por persona |
| `MAX_LISTINGS_PER_PRODUCT` | 6 | Tiendas por producto |
| `PAUSE_AFTER_INACTIVE_DAYS` | 45 | Días sin abrir la app antes de pausar sus revisiones automáticas |
| `CHECK_ALL_COOLDOWN_MIN` | 360 | Minutos entre dos «Revisar todo ahora» |
| `CRON_BACKFILL_SECONDS` | 120 | Segundos de cada cron para historial de Internet Archive |
| `LIMIT_EXEMPT_EMAILS` | (vacío) | Correos sin límite de productos/tiendas ni de «Revisar todo», separados por coma |

## Variables de entorno (Netlify)

- `BESTBUY_API_KEY` (opcional): usa la API oficial de Best Buy para la referencia de EE.UU. en vez de leer su página de búsqueda.
- `WORKER_SECRET` (opcional): secreto de las llamadas internas al worker. Si no está, se usa `SESSION_SECRET` si existe, o uno aleatorio guardado en Blobs.
- Las de la tabla de límites (opcionales).

`APP_PASSWORD` ya no se usa.

## Deploy

Cada merge a `main` publica una versión nueva: `.github/workflows/ci-deploy.yml` corre typecheck, tests y build, y luego `netlify deploy --prod`. Los pull requests solo corren las verificaciones. Requiere los secrets del repositorio `NETLIFY_AUTH_TOKEN` y `NETLIFY_SITE_ID`.

Cada deploy de producción usa 15 créditos de Netlify (300 al mes en el plan Free), así que los cambios que solo tocan `*.md`, `tests/` o `scripts/` no publican; para forzarlo, «Run workflow» en la pestaña Actions.

## Migración desde la versión de un solo usuario

`scripts/migrate-to-user.ts` mueve los datos sin dueño a una cuenta (lógica en `server/migrate.ts`). Tu id de usuario está en Ajustes → Cuenta. Necesita el id del proyecto y un token personal de Netlify:

```bash
export NETLIFY_SITE_ID=<id del proyecto> NETLIFY_AUTH_TOKEN=<token personal>
pnpm migrate:to-user --user <tu id>            # 1. plan: solo lee y muestra qué se copiaría
pnpm migrate:to-user --user <tu id> --copy     # 2. copia, lee cada copia y la compara; no borra nada
pnpm migrate:to-user --user <tu id> --delete   # 3. borra los originales (solo si la copia se verificó)
```

El paso 3 se niega si no hubo una copia verificada para ese mismo usuario, si algún original cambió después de copiarse o si falta alguna copia. Al terminar queda marcado y el script ya no hace nada más.

## Desarrollo

```bash
pnpm install
pnpm test                 # parsers (con fixtures reales), análisis y alertas
pnpm typecheck
npx tsx scripts/probe.ts  # prueba los scrapers en vivo contra las tiendas
npx tsx scripts/probe-wayback.ts <url> [n] [título]   # importación de Internet Archive (URL + SKU/modelo)
node --experimental-strip-types scripts/probe-search.ts "<título>" [sku] [--sv|--us]   # búsqueda en otras tiendas
netlify dev               # app + funciones en local (Identity se usa a través del proyecto enlazado)
```

Producción se publica desde GitHub (ver «Deploy»).
