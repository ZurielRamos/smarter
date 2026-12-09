import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { GeoService, type ManzanaLookup } from './geo.service';

const BATCH = 200;
const pct = (part: number, total: number) => (total > 0 ? Math.round((1000 * part) / total) / 10 : null);

/**
 * Cruza con las manzanas del DANE las respuestas de encuesta que tienen geolocalización
 * (`response_data.__location__`) y escribe el resultado en las columnas `geo_*` de `survey_responses`.
 * Solo toma las que aún no se cruzaron (`geo_procesado_at` vacío): sirve para las nuevas y para las existentes.
 */
@Injectable()
export class GeoEnrichmentService {
  private readonly logger = new Logger(GeoEnrichmentService.name);
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly geo: GeoService,
  ) {}

  /** Procesa un lote. Devuelve cuántas respuestas cruzó. */
  async processBatch(limit = BATCH): Promise<number> {
    const rows: { id: string; loc: { lat: number; lng: number; accuracy?: number } }[] = await this.ds.query(
      `SELECT id, response_data -> '__location__' AS loc FROM survey_responses
        WHERE geo_procesado_at IS NULL AND response_data ? '__location__'
        ORDER BY created_at LIMIT $1`,
      [limit],
    );
    const valid = rows.filter((r) => Number.isFinite(Number(r.loc?.lat)) && Number.isFinite(Number(r.loc?.lng)));
    const invalid = rows.filter((r) => !valid.includes(r));
    if (invalid.length) {
      await this.ds.query(`UPDATE survey_responses SET geo_match = 'error', geo_procesado_at = now() WHERE id = ANY($1::uuid[])`, [invalid.map((r) => r.id)]);
    }
    if (!valid.length) return invalid.length;
    let results: ManzanaLookup[];
    try {
      results = await this.geo.lookup(valid.map((r) => ({ lat: Number(r.loc.lat), lng: Number(r.loc.lng), accuracy: r.loc.accuracy ?? null })));
    } catch (err) {
      // Capa no cargada o base ocupada: se reintenta en la siguiente vuelta.
      this.logger.warn(`Cruce con manzanas DANE: ${(err as Error)?.message || err}`);
      return 0;
    }
    const cols = valid.map((r, i) => this.columns(r.id, results[i]));
    await this.ds.query(
      `UPDATE survey_responses s SET
         geo_match = v.match, geo_distancia_m = v.distancia, geo_precision_baja = v.precision_baja, geo_manzana = v.manzana,
         geo_departamento = v.dpto, geo_departamento_nombre = v.dpto_nombre, geo_municipio = v.mpio, geo_municipio_nombre = v.mpio_nombre,
         geo_clase = v.clase, geo_comuna = v.comuna, geo_estrato = v.estrato, geo_estrato_pct = v.estrato_pct,
         geo_viviendas = v.viviendas, geo_hogares = v.hogares, geo_personas = v.personas, geo_pct_internet = v.pct_internet,
         geo_detalle = v.detalle, geo_procesado_at = now()
        FROM jsonb_to_recordset($1::jsonb) AS v(
          id uuid, match text, distancia numeric, precision_baja boolean, manzana text, dpto text, dpto_nombre text, mpio text, mpio_nombre text,
          clase text, comuna text, estrato smallint, estrato_pct numeric, viviendas int, hogares int, personas int, pct_internet numeric, detalle jsonb)
       WHERE s.id = v.id`,
      [JSON.stringify(cols)],
    );
    return rows.length;
  }

  private columns(id: string, r: ManzanaLookup) {
    const viviendas = r.vivienda?.viviendas ?? null;
    return {
      id,
      match: r.matchTipo,
      distancia: r.distanciaM,
      precision_baja: r.precisionBaja,
      manzana: r.manzana?.codigo ?? null,
      dpto: r.manzana?.departamento ?? null,
      dpto_nombre: r.manzana?.departamentoNombre ?? null,
      mpio: r.manzana?.municipio ?? null,
      mpio_nombre: r.manzana?.municipioNombre ?? null,
      clase: r.manzana?.clase ?? null,
      comuna: r.manzana?.comuna ?? null,
      estrato: r.estrato?.predominante ?? null,
      estrato_pct: r.estrato?.pctPredominante ?? null,
      viviendas,
      hogares: r.vivienda?.hogares ?? null,
      personas: r.vivienda?.personas ?? null,
      pct_internet: r.servicios && viviendas ? pct(r.servicios.internet, viviendas) : null,
      detalle: r.manzana ? { estrato: r.estrato, vivienda: r.vivienda, usoSuelo: r.usoSuelo, servicios: r.servicios, poblacion: r.poblacion } : null,
    };
  }
}
