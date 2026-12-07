/**
 * Fusiona los contactos duplicados por teléfono dentro de una cuenta (mismo indicativo + número).
 *
 * Reglas (para no juntar personas distintas):
 * - Solo se fusiona un grupo si sus contactos no tienen cédulas distintas y no están ligados a dos
 *   personas centrales diferentes. Esos grupos se saltan y quedan en el reporte.
 * - Queda el contacto con historial (conversaciones, notas, actividades); si no, el más antiguo. Se usa
 *   la fusión del sistema: reapunta el historial y elimina los demás con borrado suave (recuperables).
 * - Si el grupo tiene un contacto ligado a la base central, el que queda se liga a esa persona, toma su
 *   nombre y conserva la membresía del proyecto.
 * - No liga a la central contactos que no lo estaban (no se inventa una participación en el proyecto).
 * - Antes de escribir guarda un respaldo JSON de todos los contactos de los grupos.
 *
 * Por defecto es una SIMULACIÓN. Uso (desde /backend):
 *   npx ts-node --transpile-only src/contact-network/dedupe-by-phone.script.ts --tenant=<uuid>
 *   npx ts-node --transpile-only src/contact-network/dedupe-by-phone.script.ts --tenant=<uuid> --apply
 */
import 'reflect-metadata';
import * as path from 'path';
import * as fs from 'fs';
import * as dotenv from 'dotenv';
import { DataSource } from 'typeorm';
import { ClientRecord } from '../records/record.entity';
import { Note } from '../records/note.entity';
import { Activity } from '../records/activity.entity';
import { EmailUnsubscribe } from '../providers/email-unsubscribe.entity';
import { RecordsService } from '../records/records.service';
import { ContactNetworkService } from './contact-network.service';
import { applyDedupeByPhone, planDedupeByPhone } from './dedupe-by-phone';
dotenv.config();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function run() {
  const apply = process.argv.includes('--apply');
  const tenantId = process.argv.find((a) => a.startsWith('--tenant='))?.split('=')[1];
  if (!tenantId || !UUID_RE.test(tenantId)) {
    console.error('Falta --tenant=<uuid>');
    process.exit(1);
  }
  const ds = new DataSource({
    type: 'postgres',
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    username: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    entities: [path.join(__dirname, '..', '**', '*.entity.{ts,js}')],
    synchronize: false,
    // Una sola conexión (la base admite pocas) y sin encolar en la red de contactos: este script refleja
    // la red por su cuenta.
    extra: { max: 1, options: '-c smarter.contact_sync=on' },
  });
  await ds.initialize();
  const [{ flag }] = await ds.query(`SELECT current_setting('smarter.contact_sync', true) AS flag`);
  if (flag !== 'on') throw new Error('No se pudo marcar la sesión (smarter.contact_sync); no se ejecuta para no encolar cambios');
  const records = new RecordsService(
    ds.getRepository(ClientRecord), ds.getRepository(Note), ds.getRepository(Activity), ds.getRepository(EmailUnsubscribe),
    {} as any, {} as any, {} as any, ds,
  );
  const net = new ContactNetworkService(ds, { get: (_k: string, d?: string) => d } as any, records);

  const [tenant] = await ds.query(`SELECT id, name FROM tenants WHERE id = $1`, [tenantId]);
  if (!tenant) throw new Error('La cuenta no existe');
  const { plan, report } = await planDedupeByPhone(ds, tenantId);
  console.log(`${tenant.name}: ${report.grupos} grupos con el mismo teléfono (${report.contactos} contactos). A fusionar: ${plan.length} (${plan.filter((p) => p.master).length} con su persona central). Saltados: ${report.saltados.length}.`);
  for (const s of report.saltados) console.log(`  saltado ${s.telefono}: ${s.motivo}`);
  if (!apply) {
    console.log('Simulación: no se escribió nada. Usa --apply para ejecutar.');
    await ds.destroy();
    return;
  }
  const backup = path.join('/tmp', `dedupe-${tenantId}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(backup, JSON.stringify({ tenant, plan, skipped: report.saltados }, null, 1));
  console.log(`Respaldo: ${backup}`);
  await applyDedupeByPhone(ds, records, net, tenantId, plan, report);
  fs.writeFileSync(backup.replace('.json', '-reporte.json'), JSON.stringify(report, null, 1));
  console.log(`Listo: ${report.fusionados} contactos fusionados, ${report.ligados} ligados a su persona central. Saltados: ${report.saltados.length}.`);
  await ds.destroy();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
