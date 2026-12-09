/**
 * Liga con la base central los contactos de una cuenta proyecto que aún no lo están y tienen correo (o cédula):
 * aplica a los contactos existentes la regla de la red (cédula → correo → teléfono; si no aparece y tiene
 * cédula o correo, crea la persona central). Cada persona queda en el proyecto como «Invitado» (o «Registrado»).
 *
 * Por defecto es una SIMULACIÓN. Uso (desde /backend):
 *   npx ts-node --transpile-only src/contact-network/link-by-email.script.ts --tenant=<uuid>
 *   npx ts-node --transpile-only src/contact-network/link-by-email.script.ts --tenant=<uuid> --apply
 */
import 'reflect-metadata';
import * as path from 'path';
import * as fs from 'fs';
import * as dotenv from 'dotenv';
import { DataSource } from 'typeorm';
import { ContactNetworkService } from './contact-network.service';
dotenv.config();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function run() {
  const apply = process.argv.includes('--apply');
  const tenantId = process.argv.find((a) => a.startsWith('--tenant='))?.split('=')[1];
  if (!tenantId || !UUID_RE.test(tenantId)) throw new Error('Falta --tenant=<uuid>');
  const ds = new DataSource({
    type: 'postgres',
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    username: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    entities: [path.join(__dirname, '..', '**', '*.entity.{ts,js}')],
    synchronize: false,
    // Una conexión, y sin encolar en la red: este script la refleja por su cuenta.
    extra: { max: 1, options: '-c smarter.contact_sync=on' },
  });
  await ds.initialize();
  const [{ flag }] = await ds.query(`SELECT current_setting('smarter.contact_sync', true) AS flag`);
  if (flag !== 'on') throw new Error('No se pudo marcar la sesión (smarter.contact_sync)');
  const net = new ContactNetworkService(ds, { get: (_k: string, d?: string) => d } as any);
  const [p] = await ds.query(`SELECT p.organization_tenant_id AS org, t.name FROM recruitment_project p JOIN tenants t ON t.id = p.tenant_id WHERE p.tenant_id = $1`, [tenantId]);
  if (!p?.org) throw new Error('La cuenta no es un proyecto de una organización');
  const rows: { id: string; email: string; document_number: string | null }[] = await ds.query(
    `SELECT id, email, document_number FROM clients
      WHERE tenant_id = $1 AND deleted_at IS NULL AND master_record_id IS NULL
        AND (email ~* '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$' OR coalesce(document_number, '') <> '')
      ORDER BY created_at, id`,
    [tenantId],
  );
  const [{ n: before }] = await ds.query(`SELECT count(*)::int AS n FROM clients WHERE tenant_id = $1 AND deleted_at IS NULL`, [p.org]);
  console.log(`${p.name}: ${rows.length} contactos sin ligar con correo o cédula. Base central: ${before} personas.`);
  if (!apply) {
    console.log('Simulación: no se escribió nada. Usa --apply para ejecutar.');
    await ds.destroy();
    return;
  }
  const backup = path.join('/tmp', `link-by-email-${tenantId}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(backup, JSON.stringify({ tenantId, organization: p.org, records: rows }, null, 1));
  console.log(`Respaldo: ${backup}`);
  const result = { linked: 0, skipped: 0, errors: [] as string[] };
  for (const r of rows) {
    try {
      const out = await net.processRecord(r.id);
      if (out === 'linked') result.linked++;
      else result.skipped++;
    } catch (err) {
      result.errors.push(`${r.id}: ${(err as Error).message}`);
    }
  }
  const [{ n: after }] = await ds.query(`SELECT count(*)::int AS n FROM clients WHERE tenant_id = $1 AND deleted_at IS NULL`, [p.org]);
  console.log(`Listo: ${result.linked} ligados, ${result.skipped} sin ligar, ${result.errors.length} errores. Personas nuevas en la central: ${after - before}.`);
  for (const e of result.errors.slice(0, 10)) console.log(`  ${e}`);
  await ds.destroy();
}
run().catch((err) => {
  console.error(err);
  process.exit(1);
});
