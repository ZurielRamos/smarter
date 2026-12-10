import { Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { EntityManager } from 'typeorm';
import { documentKey, phoneKey, PHONE_TAIL_SQL } from '../contact-network/contact-network.service';
import { clean } from './survey-client.mapper';
import type { SurveySyncService } from './survey-sync.service';

const PG_UNIQUE = '23505';

/** Encuestador leído de Survey, ya normalizado a campos de contacto. */
export interface SurveyPerson {
  surveyUserId: number;
  fullName: string | null;
  firstName: string | null;
  lastName: string | null;
  documentNumber: string | null;
  email: string | null;
  phone: string | null;
  countryCode: string | null;
  address: string | null;
  city: string | null;
  region: string | null;
  /** 0 inactivo, 1 activo, 2 sin confirmar cuenta. */
  estado: number | null;
  recomendado: number | null;
}

export const SURVEY_USER_STATES: Record<number, string> = { 0: 'Inactivo', 1: 'Activo', 2: 'Sin confirmar cuenta' };

export function normalizeSurveyUser(raw: Record<string, unknown>): SurveyPerson {
  const fullName = clean(raw.nombre)?.replace(/\s+/g, ' ') ?? null;
  const [first, ...rest] = (fullName ?? '').split(' ');
  const dial = clean(raw.telefono_indicativo)?.replace(/\D+/g, '') || null;
  let phoneDigits = clean(raw.telefono)?.replace(/\D+/g, '') || null;
  // Algunos traen el indicativo dentro del número («573001112222», «+57 300…»): va solo en el indicativo.
  if (phoneDigits && phoneDigits.length > 10 && phoneDigits.startsWith(dial || '57')) phoneDigits = phoneDigits.slice((dial || '57').length);
  const doc = clean(raw.cedula);
  return {
    surveyUserId: Number(raw.id),
    fullName,
    firstName: first || null,
    lastName: rest.join(' ') || null,
    documentNumber: doc && documentKey(doc) ? doc.replace(/\s+/g, '') : null,
    email: clean(raw.email)?.toLowerCase() ?? null,
    phone: phoneDigits && phoneDigits.length >= 6 ? phoneDigits : null,
    countryCode: phoneDigits && phoneDigits.length >= 6 ? `+${dial || '57'}` : null,
    address: clean(raw.direccion),
    city: clean(raw.ciudad),
    region: clean(raw.departamento),
    estado: raw.estado === null || raw.estado === undefined ? null : Number(raw.estado),
    recomendado: raw.recomendado === null || raw.recomendado === undefined ? null : Number(raw.recomendado),
  };
}

export const hashSurveyPerson = (p: SurveyPerson) => createHash('sha256').update(JSON.stringify(p)).digest('hex');

/**
 * Encuestadores de Survey → contactos de la base central (cuenta organización). Solo en este sentido
 * por ahora: Survey manda sobre los datos que trae; los campos que Survey tiene vacíos no borran nada.
 *
 * Emparejamiento: vínculo previo (`survey_contact_links`) → cédula → correo (si no tiene cédula) → teléfono → nuevo.
 * Por teléfono no se juntan dos cédulas distintas (un teléfono compartido no junta a dos personas).
 * Los datos bancarios y los documentos no se traen (los documentos son por proyecto).
 */
/** Campos de la persona central con su última liquidación en Survey (fecha AAAA-MM-DD y cuántas tiene). */
export const LIQUIDATION_FIELDS = { last: 'ultima_liquidacion', total: 'liquidaciones_survey' } as const;

export class SurveyContactSync {
  private readonly logger = new Logger('SurveyContactSync');

  constructor(private readonly core: SurveySyncService) {}

  private get ds() {
    return this.core.ds;
  }

  /** Últimas liquidaciones de Survey (entidad «liquidation»): se guardan por encuestador y se pasan a su persona. */
  async applyLiquidations(orgId: string, raws: Record<string, unknown>[]): Promise<number> {
    const rows = raws
      .map((r) => ({ id: Number(r.id), last: typeof r.ultima_liquidacion === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.ultima_liquidacion) ? r.ultima_liquidacion : null, total: Number(r.liquidaciones) || 0 }))
      .filter((r) => Number.isInteger(r.id) && r.id > 0);
    if (!rows.length) return 0;
    await this.ds.query(
      `INSERT INTO survey_user_liquidations (tenant_id, survey_user_id, last_at, total, updated_at)
       SELECT $1, v.id, v.last::date, v.total, now() FROM jsonb_to_recordset($2::jsonb) AS v(id int, last text, total int)
       ON CONFLICT (tenant_id, survey_user_id) DO UPDATE SET last_at = EXCLUDED.last_at, total = EXCLUDED.total, updated_at = now()`,
      [orgId, JSON.stringify(rows)],
    );
    return this.refreshLiquidationFields(orgId);
  }

  /**
   * Pasa la última liquidación a las personas ligadas a su usuario de Survey (campos `ultima_liquidacion` y
   * `liquidaciones_survey`). Solo escribe las que cambian; sirve también para quienes se ligaron después.
   */
  async refreshLiquidationFields(orgId: string): Promise<number> {
    const res = await this.ds.query(
      `UPDATE clients c SET custom_data = coalesce(c.custom_data, '{}'::jsonb)
              || jsonb_build_object('${LIQUIDATION_FIELDS.last}', to_char(v.last_at, 'YYYY-MM-DD'), '${LIQUIDATION_FIELDS.total}', v.total)
         FROM (SELECT DISTINCT ON (l.record_id) l.record_id, s.last_at, s.total
                 FROM survey_contact_links l JOIN survey_user_liquidations s ON s.tenant_id = l.tenant_id AND s.survey_user_id = l.survey_user_id
                WHERE l.tenant_id = $1 ORDER BY l.record_id, s.last_at DESC NULLS LAST) v
        WHERE c.id = v.record_id
          AND (c.custom_data ->> '${LIQUIDATION_FIELDS.last}' IS DISTINCT FROM to_char(v.last_at, 'YYYY-MM-DD')
               OR (c.custom_data ->> '${LIQUIDATION_FIELDS.total}')::int IS DISTINCT FROM v.total)
        RETURNING c.id`,
      [orgId],
    );
    return Array.isArray(res?.[0]) ? res[0].length : Array.isArray(res) ? res.length : 0;
  }
  async applyInbound(orgId: string, raw: Record<string, unknown>): Promise<'created' | 'updated' | 'linked' | 'echo' | 'skipped'> {
    const person = normalizeSurveyUser(raw);
    if (!Number.isInteger(person.surveyUserId) || person.surveyUserId <= 0) return 'skipped';
    if (!person.fullName && !person.documentNumber && !person.email) return 'skipped';
    const hash = hashSurveyPerson(person);
    return this.ds.transaction(async (em) => {
      // Se procesan varios en paralelo: la misma persona (misma cédula o correo) va de a uno.
      const lockKey = documentKey(person.documentNumber) ?? person.email ?? `user:${person.surveyUserId}`;
      await em.query(`SELECT pg_advisory_xact_lock(7203043, hashtext($1 || ':' || $2))`, [orgId, lockKey]);
      const [link] = await em.query(`SELECT * FROM survey_contact_links WHERE tenant_id = $1 AND survey_user_id = $2`, [orgId, person.surveyUserId]);
      let recordId: string | null = null;
      if (link) {
        const [alive] = await em.query(`SELECT id FROM clients WHERE id = $1 AND deleted_at IS NULL`, [link.record_id]);
        if (alive && link.survey_sync_hash === hash) return 'echo' as const;
        recordId = alive?.id ?? null;
      }
      let result: 'created' | 'updated' | 'linked' = 'updated';
      if (!recordId) {
        recordId = await this.findExisting(em, orgId, person);
        result = recordId ? 'linked' : 'created';
      }
      if (recordId) await this.update(em, recordId, person);
      else recordId = await this.create(em, orgId, person);
      await em.query(
        `INSERT INTO survey_contact_links (tenant_id, survey_user_id, record_id, survey_sync_hash) VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, survey_user_id) DO UPDATE SET record_id = EXCLUDED.record_id, survey_sync_hash = EXCLUDED.survey_sync_hash, updated_at = now()`,
        [orgId, person.surveyUserId, recordId, hash],
      );
      return result;
    });
  }

  /**
   * Aplica una página completa de encuestadores con pocas consultas y una sola conexión (la base remota
   * admite pocas conexiones y cada consulta cuesta por la latencia). Mismas reglas que `applyInbound`.
   */
  async applyBatch(orgId: string, raws: Record<string, unknown>[]): Promise<{ created: number; updated: number; skipped: number }> {
    const people = raws.map(normalizeSurveyUser).filter((p) => Number.isInteger(p.surveyUserId) && p.surveyUserId > 0 && (p.fullName || p.documentNumber || p.email));
    const out = { created: 0, updated: 0, skipped: raws.length - people.length };
    if (!people.length) return out;
    await this.ds.transaction(async (em) => {
      await em.query(`SELECT pg_advisory_xact_lock(7203043, hashtext($1))`, [orgId]);
      const hashes = new Map(people.map((p) => [p.surveyUserId, hashSurveyPerson(p)]));
      const links: { survey_user_id: number; record_id: string; survey_sync_hash: string | null; alive: boolean }[] = await em.query(
        `SELECT l.survey_user_id, l.record_id, l.survey_sync_hash, (c.id IS NOT NULL) AS alive
           FROM survey_contact_links l LEFT JOIN clients c ON c.id = l.record_id AND c.deleted_at IS NULL
          WHERE l.tenant_id = $1 AND l.survey_user_id = ANY($2::int[])`,
        [orgId, people.map((p) => p.surveyUserId)],
      );
      const linkBy = new Map(links.map((l) => [Number(l.survey_user_id), l]));
      const docKeys = [...new Set(people.map((p) => documentKey(p.documentNumber)).filter((k): k is string => !!k))];
      const emails = [...new Set(people.filter((p) => !documentKey(p.documentNumber) && p.email).map((p) => p.email!))];
      const byDoc = new Map<string, string>();
      const byEmail = new Map<string, string>();
      if (docKeys.length) {
        const rows: { key: string; id: string }[] = await em.query(
          `SELECT DISTINCT ON (key) key, id FROM (
             SELECT regexp_replace(upper(coalesce(document_number, '')), '[^0-9A-Z]', '', 'g') AS key, id, created_at
               FROM clients WHERE tenant_id = $1 AND deleted_at IS NULL AND document_number IS NOT NULL) t
            WHERE key = ANY($2::text[]) ORDER BY key, created_at`,
          [orgId, docKeys],
        );
        for (const r of rows) byDoc.set(r.key, r.id);
      }
      if (emails.length) {
        const rows: { email: string; id: string }[] = await em.query(
          `SELECT DISTINCT ON (lower(trim(email))) lower(trim(email)) AS email, id FROM clients
            WHERE tenant_id = $1 AND deleted_at IS NULL AND (document_number IS NULL OR document_number = '') AND lower(trim(email)) = ANY($2::text[])
            ORDER BY lower(trim(email)), created_at`,
          [orgId, emails],
        );
        for (const r of rows) byEmail.set(r.email, r.id);
      }

      const byPhone = await this.phoneCandidates(em, orgId, people);
      const usedByPhone = new Set<string>();
      const findByPhone = (p: SurveyPerson): string | undefined => {
        const k = phoneKey(p.phone, p.countryCode);
        const doc = documentKey(p.documentNumber);
        const hit = k ? (byPhone.get(k) ?? []).find((c) => !usedByPhone.has(c.id) && (!doc || !c.key || c.key === doc)) : undefined;
        if (hit) usedByPhone.add(hit.id);
        return hit?.id;
      };
      // Destino de cada persona: vínculo vivo → cédula → correo → teléfono → nueva (la misma persona dos veces en la página, una sola vez).
      const pendingNew = new Map<string, SurveyPerson>();
      const assign: { person: SurveyPerson; target: string | { newKey: string } }[] = [];
      for (const p of people) {
        const link = linkBy.get(p.surveyUserId);
        if (link?.alive && link.survey_sync_hash === hashes.get(p.surveyUserId)) {
          out.skipped++;
          continue;
        }
        const key = documentKey(p.documentNumber);
        const target = (link?.alive ? link.record_id : null) ?? (key ? byDoc.get(key) : p.email ? byEmail.get(p.email) : undefined) ?? findByPhone(p);
        if (target) {
          assign.push({ person: p, target });
          continue;
        }
        const newKey = key ? `doc:${key}` : p.email ? `mail:${p.email}` : `user:${p.surveyUserId}`;
        if (!pendingNew.has(newKey)) pendingNew.set(newKey, p);
        assign.push({ person: p, target: { newKey } });
      }

      // Altas: teléfonos que ya son de otro contacto (o repetidos en la página) se dejan vacíos.
      const created = new Map<string, string>();
      if (pendingNew.size) {
        const news = [...pendingNew.entries()];
        const phones = news.map(([, p]) => p.phone).filter((x): x is string => !!x);
        const taken = new Set<string>(
          phones.length
            ? (await em.query(`SELECT lower(trim(phone)) AS phone FROM clients WHERE tenant_id = $1 AND lower(trim(phone)) = ANY($2::text[])`, [orgId, phones])).map((r: any) => r.phone)
            : [],
        );
        const cols = ['full_name', 'first_name', 'last_name', 'document_type', 'document_number', 'email', 'phone', 'country_code', 'address', 'city', 'region'];
        const values: unknown[] = [orgId];
        const tuples: string[] = [];
        for (const [, p] of news) {
          const f = this.fields(p);
          if (f.phone && taken.has(String(f.phone).toLowerCase())) {
            delete f.phone;
            delete f.country_code;
          } else if (f.phone) taken.add(String(f.phone).toLowerCase());
          const start = values.length;
          for (const c of cols) values.push(f[c] ?? null);
          values.push(JSON.stringify(this.surveyData(p)));
          tuples.push(`($1, ${cols.map((_, i) => `$${start + i + 1}`).join(', ')}, 'lead', 'import', 'Survey', $${start + cols.length + 1}::jsonb)`);
        }
        // Personas nuevas: no hay contactos de proyecto que actualizar, así que no se encolan en la red.
        await em.query(`SET LOCAL smarter.contact_sync = 'on'`);
        const ids: { id: string }[] = await em.query(
          `INSERT INTO clients (tenant_id, ${cols.join(', ')}, status, channel_source, source, custom_data) VALUES ${tuples.join(', ')} RETURNING id`,
          values,
        );
        await em.query(`SET LOCAL smarter.contact_sync = 'off'`);
        news.forEach(([key], i) => created.set(key, ids[i].id));
        out.created += news.length;
      }

      // Cambios: un UPDATE por persona existente, pero en la misma conexión y transacción.
      for (const a of assign) {
        if (typeof a.target !== 'string') continue;
        await this.update(em, a.target, a.person);
        out.updated++;
      }

      // Vínculos de todos.
      const linkRows = assign.map((a) => [a.person.surveyUserId, typeof a.target === 'string' ? a.target : created.get(a.target.newKey)!, hashes.get(a.person.surveyUserId)!] as const);
      if (linkRows.length) {
        const params: unknown[] = [orgId];
        const tuples = linkRows.map(([u, r, h]) => {
          params.push(u, r, h);
          return `($1, $${params.length - 2}::int, $${params.length - 1}::uuid, $${params.length})`;
        });
        await em.query(
          `INSERT INTO survey_contact_links (tenant_id, survey_user_id, record_id, survey_sync_hash) VALUES ${tuples.join(', ')}
           ON CONFLICT (tenant_id, survey_user_id) DO UPDATE SET record_id = EXCLUDED.record_id, survey_sync_hash = EXCLUDED.survey_sync_hash, updated_at = now()`,
          params,
        );
      }
    });
    return out;
  }

  /** Contacto de la organización que ya es esta persona: por cédula; sin cédula, por correo; si no, por teléfono. */
  private async findExisting(em: EntityManager, orgId: string, p: SurveyPerson): Promise<string | null> {
    const key = documentKey(p.documentNumber);
    if (key) {
      const [row] = await em.query(
        `SELECT id FROM clients WHERE tenant_id = $1 AND deleted_at IS NULL AND regexp_replace(upper(coalesce(document_number, '')), '[^0-9A-Z]', '', 'g') = $2 ORDER BY created_at LIMIT 1`,
        [orgId, key],
      );
      if (row) return row.id;
    } else if (p.email) {
      const [row] = await em.query(
        `SELECT id FROM clients WHERE tenant_id = $1 AND deleted_at IS NULL AND lower(trim(email)) = $2 AND (document_number IS NULL OR document_number = '') ORDER BY created_at LIMIT 1`,
        [orgId, p.email],
      );
      if (row) return row.id;
    }
    const k = phoneKey(p.phone, p.countryCode);
    const hit = k ? ((await this.phoneCandidates(em, orgId, [p])).get(k) ?? []).find((c) => !key || !c.key || c.key === key) : undefined;
    return hit?.id ?? null;
  }
  /** Contactos de la organización con el mismo teléfono (indicativo + número) que alguna de estas personas. */
  private async phoneCandidates(em: EntityManager, orgId: string, people: SurveyPerson[]): Promise<Map<string, { id: string; key: string | null }[]>> {
    const out = new Map<string, { id: string; key: string | null }[]>();
    const keys = new Set(people.map((p) => phoneKey(p.phone, p.countryCode)).filter((k): k is string => !!k));
    if (!keys.size) return out;
    const rows: { id: string; phone: string; country_code: string | null; key: string }[] = await em.query(
      `SELECT id, phone, country_code, regexp_replace(upper(coalesce(document_number, '')), '[^0-9A-Z]', '', 'g') AS key FROM clients
        WHERE tenant_id = $1 AND deleted_at IS NULL AND ${PHONE_TAIL_SQL('phone')} = ANY($2::text[]) ORDER BY created_at`,
      [orgId, [...new Set([...keys].map((k) => k.slice(-7)))]],
    );
    for (const r of rows) {
      const k = phoneKey(r.phone, r.country_code);
      if (k && keys.has(k)) out.set(k, [...(out.get(k) ?? []), { id: r.id, key: r.key || null }]);
    }
    return out;
  }

  private fields(p: SurveyPerson): Record<string, unknown> {
    const f: Record<string, unknown> = {
      full_name: p.fullName,
      first_name: p.firstName,
      last_name: p.lastName,
      document_type: p.documentNumber ? 'CC' : null,
      document_number: p.documentNumber,
      email: p.email,
      phone: p.phone,
      country_code: p.countryCode,
      address: p.address,
      city: p.city,
      region: p.region,
    };
    // Los vacíos de Survey no borran lo que el contacto tenga.
    return Object.fromEntries(Object.entries(f).filter(([, v]) => v !== null && v !== undefined && v !== ''));
  }

  private surveyData(p: SurveyPerson) {
    return { survey: { userId: p.surveyUserId, estado: p.estado, estadoLabel: p.estado != null ? (SURVEY_USER_STATES[p.estado] ?? null) : null, recomendado: p.recomendado } };
  }

  private async create(em: EntityManager, orgId: string, p: SurveyPerson): Promise<string> {
    const insert = async (fields: Record<string, unknown>) => {
      const cols = Object.keys(fields);
      await em.query('SAVEPOINT contact_insert');
      try {
        const [row] = await em.query(
          `INSERT INTO clients (tenant_id, ${cols.join(', ')}, status, channel_source, source, custom_data)
           VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}, 'lead', 'import', 'Survey', $${cols.length + 2})
           RETURNING id`,
          [orgId, ...cols.map((c) => fields[c]), JSON.stringify(this.surveyData(p))],
        );
        await em.query('RELEASE SAVEPOINT contact_insert');
        return row.id as string;
      } catch (err) {
        await em.query('ROLLBACK TO SAVEPOINT contact_insert');
        throw err;
      }
    };
    const fields = this.fields(p);
    try {
      return await insert(fields);
    } catch (err) {
      if ((err as { code?: string })?.code !== PG_UNIQUE || !fields.phone) throw err;
      // El teléfono ya es de otro contacto de la organización: se crea sin él.
      const { phone: _p, country_code: _c, ...rest } = fields;
      this.logger.warn(`Encuestador ${p.surveyUserId} creado sin teléfono: ${fields.phone} ya es de otro contacto`);
      return insert(rest);
    }
  }

  private async update(em: EntityManager, recordId: string, p: SurveyPerson) {
    const run = async (fields: Record<string, unknown>) => {
      const cols = Object.keys(fields);
      await em.query('SAVEPOINT contact_update');
      try {
        await em.query(
          `UPDATE clients SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}${cols.length ? ', ' : ''}
             custom_data = coalesce(custom_data, '{}'::jsonb) || $${cols.length + 2}::jsonb, updated_at = now()
           WHERE id = $1`,
          [recordId, ...cols.map((c) => fields[c]), JSON.stringify(this.surveyData(p))],
        );
        await em.query('RELEASE SAVEPOINT contact_update');
      } catch (err) {
        await em.query('ROLLBACK TO SAVEPOINT contact_update');
        throw err;
      }
    };
    const fields = this.fields(p);
    try {
      await run(fields);
    } catch (err) {
      if ((err as { code?: string })?.code !== PG_UNIQUE || !fields.phone) throw err;
      const { phone: _p, country_code: _c, ...rest } = fields;
      await run(rest);
    }
  }
}
