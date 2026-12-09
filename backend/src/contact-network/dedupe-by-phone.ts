import { DataSource } from 'typeorm';
import type { RecordsService } from '../records/records.service';
import { ContactNetworkService, documentKey, phoneKey } from './contact-network.service';
import { NOT_RESPONDENT_SQL } from '../reclutamiento/validation/validation.constants';

export interface DedupeReport {
  grupos: number;
  contactos: number;
  fusionados: number;
  ligados: number;
  saltados: { telefono: string; motivo: string; ids: string[] }[];
}
export interface DedupePlanItem {
  key: string;
  group: any[];
  master: string | null;
}

/**
 * Duplicados por teléfono (indicativo + número) dentro de una cuenta.
 *
 * - Un grupo con cédulas distintas o ligado a dos personas centrales distintas no se toca (queda en el reporte).
 * - Si el grupo está ligado a una persona central, o su teléfono es el de una persona central que ya tiene
 *   contacto en esta cuenta, todos se ligan a ella y se fusionan con la fusión de la red (queda el que tiene
 *   historial, con el nombre de la central y la membresía).
 * - Si no, se fusionan con la fusión de contactos (queda el que tiene historial; si no, el más antiguo).
 * - Nunca liga a la central un contacto cuya persona no está ya en esta cuenta.
 */
export async function planDedupeByPhone(ds: DataSource, tenantId: string): Promise<{ plan: DedupePlanItem[]; report: DedupeReport }> {
  const rows: any[] = await ds.query(
    `SELECT c.*, (SELECT count(*) FROM conversations v WHERE v.record_id = c.id) + (SELECT count(*) FROM notes n WHERE n.record_id = c.id)
            + (SELECT count(*) FROM activities a WHERE a.record_id = c.id) AS related
       FROM clients c WHERE c.tenant_id = $1 AND c.deleted_at IS NULL AND ${NOT_RESPONDENT_SQL('c')}`,
    [tenantId],
  );
  // Personas centrales que ya tienen contacto en esta cuenta, por teléfono.
  const centrals: any[] = await ds.query(
    `SELECT DISTINCT mc.id, mc.phone, mc.country_code, mc.document_number FROM clients mc
      WHERE mc.deleted_at IS NULL AND coalesce(mc.phone, '') <> ''
        AND (EXISTS (SELECT 1 FROM clients l WHERE l.master_record_id = mc.id AND l.tenant_id = $1 AND l.deleted_at IS NULL)
             OR EXISTS (SELECT 1 FROM project_members m WHERE m.master_record_id = mc.id AND m.project_tenant_id = $1))`,
    [tenantId],
  );
  const centralByPhone = new Map<string, any[]>();
  for (const c of centrals) {
    const k = phoneKey(c.phone, c.country_code);
    if (k) centralByPhone.set(k, [...(centralByPhone.get(k) ?? []), c]);
  }
  const groups = new Map<string, any[]>();
  for (const r of rows) {
    const k = phoneKey(r.phone, r.country_code);
    if (k) groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const report: DedupeReport = { grupos: 0, contactos: 0, fusionados: 0, ligados: 0, saltados: [] };
  const plan: DedupePlanItem[] = [];
  for (const [key, group] of groups) {
    const linked = new Set(group.map((r) => r.master_record_id).filter(Boolean));
    const central = centralByPhone.get(key) ?? [];
    // Un contacto solo cuenta si su persona central ya tiene otro contacto aquí (sin teléfono, por ejemplo).
    if (group.length === 1 && (linked.size || central.length !== 1)) continue;
    const docs = new Set([...group.map((r) => documentKey(r.document_number))].filter(Boolean));
    let master: string | null = linked.size === 1 ? [...linked][0] : null;
    if (!master && !linked.size && central.length === 1) {
      const ck = documentKey(central[0].document_number);
      if (!ck || !docs.size || (docs.size === 1 && docs.has(ck))) master = central[0].id;
    }
    if (group.length === 1 && !master) continue;
    report.grupos++;
    report.contactos += group.length;
    if (docs.size > 1) report.saltados.push({ telefono: key, motivo: 'cédulas distintas', ids: group.map((r) => r.id) });
    else if (linked.size > 1) report.saltados.push({ telefono: key, motivo: 'ligados a personas centrales distintas', ids: group.map((r) => r.id) });
    else if (!linked.size && central.length > 1) report.saltados.push({ telefono: key, motivo: 'el teléfono es de varias personas centrales', ids: group.map((r) => r.id) });
    else plan.push({ key, group, master });
  }
  return { plan, report };
}

export async function applyDedupeByPhone(
  ds: DataSource,
  records: Pick<RecordsService, 'mergeRecords'>,
  net: ContactNetworkService,
  tenantId: string,
  plan: DedupePlanItem[],
  report: DedupeReport,
): Promise<DedupeReport> {
  for (const { group, master } of plan) {
    try {
      if (master) {
        const unlinked = group.filter((r) => !r.master_record_id).map((r) => r.id);
        const before: any[] = await ds.query(`SELECT count(*)::int AS n FROM clients WHERE tenant_id = $1 AND master_record_id = $2 AND deleted_at IS NULL`, [tenantId, master]);
        await ds.query(
          `UPDATE clients SET master_record_id = $2 WHERE id = ANY($1::uuid[])`,
          [unlinked, master],
        );
        await net.mergeLocalDuplicates(tenantId, master);
        report.ligados += unlinked.length;
        report.fusionados += before[0].n + unlinked.length - 1;
      } else {
        const sorted = [...group].sort((a, b) => Number(b.related) - Number(a.related) || new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
        await records.mergeRecords(tenantId, sorted[0].id, sorted.slice(1).map((r) => r.id), { actorName: 'Limpieza de duplicados por teléfono' });
        report.fusionados += group.length - 1;
      }
    } catch (err) {
      report.saltados.push({ telefono: group[0].phone, motivo: `error: ${(err as Error)?.message || err}`, ids: group.map((r) => r.id) });
    }
  }
  return report;
}
