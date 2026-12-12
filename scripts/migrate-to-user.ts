// Moves the single-user data (from before accounts existed) into one person's folder in Netlify Blobs.
//
//   NETLIFY_SITE_ID=… NETLIFY_AUTH_TOKEN=… npx tsx scripts/migrate-to-user.ts --user <identity-user-id>           # 1. plan (read-only)
//   NETLIFY_SITE_ID=… NETLIFY_AUTH_TOKEN=… npx tsx scripts/migrate-to-user.ts --user <identity-user-id> --copy    # 2. copy + verify
//   NETLIFY_SITE_ID=… NETLIFY_AUTH_TOKEN=… npx tsx scripts/migrate-to-user.ts --user <identity-user-id> --delete  # 3. delete originals
//
// Your user id is shown in the app under Ajustes → Cuenta. Nothing is ever deleted by step 2, and step 3 refuses
// to run unless step 2 finished and verified for the same user. See server/migrate.ts.
import { blobKV, type DB } from '../server/db';
import { copy, deleteOriginals, plan } from '../server/migrate';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const userId = value('--user');
const siteID = value('--site') ?? process.env.NETLIFY_SITE_ID;
const token = process.env.NETLIFY_AUTH_TOKEN;
if (!userId || !siteID || !token) {
  console.error(
    'Uso: NETLIFY_SITE_ID=<id del proyecto> NETLIFY_AUTH_TOKEN=<token personal> npx tsx scripts/migrate-to-user.ts --user <id de usuario> [--copy | --delete] [--overwrite]',
  );
  process.exit(1);
}
if (flag('--copy') && flag('--delete')) {
  console.error('Usa --copy y --delete en dos pasos separados.');
  process.exit(1);
}

const db: DB = {
  products: blobKV('pt-products', { siteID, token }),
  history: blobKV('pt-history', { siteID, token }),
  meta: blobKV('pt-meta', { siteID, token }),
};

const p = await plan(db, userId);
console.log(`Usuario destino: ${userId}`);
console.log(`Datos sin dueño: ${p.counts.products} productos, ${p.counts.history} historiales, ${p.counts.meta} llaves de ajustes/avisos.`);
if (p.marker) console.log(`Estado previo: ${JSON.stringify({ ...p.marker, hashes: undefined })}`);
if (p.alreadyCopied) console.log(`Ya copiadas (idénticas): ${p.alreadyCopied}`);
if (p.conflicts.length) console.log(`Conflictos (ya existen con otro contenido): ${p.conflicts.map((k) => `${k.store}:${k.key}`).join(', ')}`);

try {
  if (flag('--copy')) {
    console.log('\nCopiando…');
    const r = await copy(db, userId, { overwrite: flag('--overwrite'), log: console.log });
    console.log(`✅ Copia verificada: ${r.copied} copiadas, ${r.skipped} ya estaban. No se borró nada.`);
    console.log('Abre la app con tu cuenta y revisa que todo esté. Luego borra los originales con --delete.');
  } else if (flag('--delete')) {
    console.log('\nComprobando y borrando originales…');
    const r = await deleteOriginals(db, userId, console.log);
    console.log(`✅ Listo: ${r.deleted} llaves originales borradas. La migración quedó marcada como terminada.`);
  } else {
    console.log('\nNada cambió (modo plan). Siguiente paso: --copy');
  }
} catch (e) {
  console.error(`\n❌ ${(e as Error).message}`);
  process.exit(1);
}
