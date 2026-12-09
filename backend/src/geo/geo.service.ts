import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

/** Tabla general (no es de ninguna cuenta): manzanas del DANE, cargada con tools/geo/cargar_manzanas_dane.py. */
export const MANZANAS_TABLE = 'geo.dane_manzanas';
/** DIVIPOLA del DANE: nombres de departamentos y municipios (datos.gov.co gdxc-w37w). */
export const DIVIPOLA_TABLE = 'geo.divipola_municipios';
export const MAX_POINTS = 500;
export const DEFAULT_RADIUS_M = 50;
/** ~66 m en grados: prefiltro con el índice espacial antes de medir en metros. */
const PREFILTER_DEG = 0.0006;

export type MatchTipo = 'exacto' | 'cercano_50m' | 'sin_cobertura';
export interface GeoPoint {
  lat: number;
  lng: number;
  /** Precisión del GPS en metros (si se conoce). */
  accuracy?: number | null;
}
export interface ManzanaLookup {
  lat: number;
  lng: number;
  matchTipo: MatchTipo;
  /** Distancia en metros del punto a la manzana (0 si cae dentro). */
  distanciaM: number | null;
  /** La precisión del GPS supera el umbral: el resultado puede ser de otra manzana. */
  precisionBaja: boolean;
  manzana: {
    codigo: string;
    /** Código DANE del departamento (2 dígitos) y su nombre. */
    departamento: string;
    departamentoNombre: string | null;
    /** Código DANE del municipio (5 dígitos) y su nombre. */
    municipio: string;
    municipioNombre: string | null;
    clase: 'cabecera' | 'centro_poblado' | 'resto';
    comuna: string | null;
    tipoComuna: string | null;
    areaM2: number | null;
  } | null;
  estrato: { predominante: number | null; pctPredominante: number | null; viviendas: Record<'1' | '2' | '3' | '4' | '5' | '6' | 'sin_estrato', number> } | null;
  vivienda: {
    viviendas: number; hogares: number; personas: number; densidad: number | null;
    casas: number; apartamentos: number; cuartos: number; desocupadas: number; temporales: number;
  } | null;
  usoSuelo: { residencial: number; mixto: number; noResidencial: number; comercio: number; servicios: number; industria: number; institucional: number } | null;
  servicios: { viviendas: number; energia: number; acueducto: number; alcantarillado: number; gasNatural: number; recoleccionBasuras: number; internet: number } | null;
  poblacion: {
    hombres: number; mujeres: number;
    edad: Record<'0_9' | '10_19' | '20_29' | '30_39' | '40_49' | '50_59' | '60_69' | '70_79' | '80_mas', number>;
    educacion: { ninguno: number; primaria: number; secundaria: number; superior: number; posgrado: number };
  } | null;
}

const CLASES: Record<string, 'cabecera' | 'centro_poblado' | 'resto'> = { '1': 'cabecera', '2': 'centro_poblado', '3': 'resto' };
const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

/**
 * Consulta de ubicaciones contra las manzanas del DANE (MGN2018 + CNPV2018). Disponible para todas las cuentas:
 * la tabla es una sola, general. Punto dentro de una manzana → «exacto»; si no (calles, andenes), la manzana más
 * cercana dentro del radio → «cercano_50m»; si no hay → «sin_cobertura» (p. ej. área rural dispersa).
 */
@Injectable()
export class GeoService {
  private available: { at: number; ok: boolean } | null = null;
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async lookup(points: GeoPoint[], opts: { radiusM?: number; maxAccuracyM?: number } = {}): Promise<ManzanaLookup[]> {
    if (!Array.isArray(points) || !points.length) throw new BadRequestException('Envía al menos un punto');
    if (points.length > MAX_POINTS) throw new BadRequestException(`Máximo ${MAX_POINTS} puntos por consulta`);
    const clean = points.map((p, i) => {
      const lat = Number(p?.lat);
      const lng = Number(p?.lng);
      if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
        throw new BadRequestException(`Punto ${i + 1}: latitud o longitud no válida`);
      }
      const accuracy = p?.accuracy === null || p?.accuracy === undefined || p?.accuracy === ('' as any) ? null : Number(p.accuracy);
      return { lat, lng, accuracy: Number.isFinite(accuracy as number) ? (accuracy as number) : null };
    });
    const radius = Math.min(Math.max(Number(opts.radiusM ?? DEFAULT_RADIUS_M) || DEFAULT_RADIUS_M, 0), 200);
    const maxAccuracy = Number(opts.maxAccuracyM ?? DEFAULT_RADIUS_M) || DEFAULT_RADIUS_M;
    await this.assertAvailable();
    const rows: any[] = await this.ds.query(
      `WITH p AS (
         SELECT t.i, t.lat, t.lng, ST_SetSRID(ST_MakePoint(t.lng, t.lat), 4326) AS g
           FROM unnest($1::float8[], $2::float8[]) WITH ORDINALITY AS t(lat, lng, i))
       SELECT p.i, m.*
         FROM p
         LEFT JOIN LATERAL (
           SELECT ST_Contains(z.geom, p.g) AS exacto,
                  round(ST_Distance(z.geom::geography, p.g::geography)::numeric, 1) AS distancia,
                  z.cod_dane_a, z.dpto_ccdgo, z.mpio_cdpmp, z.clas_ccdgo, z.nmb_lc_cm, z.tp_lc_cm, z.area,
                  z.estrato_predominante, z.estrato_pct,
                  z.tp19_ee_e1, z.tp19_ee_e2, z.tp19_ee_e3, z.tp19_ee_e4, z.tp19_ee_e5, z.tp19_ee_e6, z.tp19_ee_e9,
                  z.tvivienda, z.tp16_hog, z.tp27_perso, z.densidad,
                  z.tp14_1_tip, z.tp14_2_tip, z.tp14_3_tip, z.tp15_3_ocu, z.tp15_4_ocu,
                  z.tp9_1_uso, z.tp9_2_uso, z.tp9_3_uso,
                  coalesce(z.tp9_2_2_mi, 0) + coalesce(z.tp9_3_2_no, 0) AS comercio,
                  coalesce(z.tp9_2_3_mi, 0) + coalesce(z.tp9_3_3_no, 0) AS servicios_uso,
                  coalesce(z.tp9_2_1_mi, 0) + coalesce(z.tp9_3_1_no, 0) AS industria,
                  z.tp9_3_5_no,
                  z.tp19_ee_1, z.tp19_acu_1, z.tp19_alc_1, z.tp19_gas_1, z.tp19_recb1, z.tp19_inte1,
                  z.tp32_1_sex, z.tp32_2_sex,
                  z.tp34_1_eda, z.tp34_2_eda, z.tp34_3_eda, z.tp34_4_eda, z.tp34_5_eda, z.tp34_6_eda, z.tp34_7_eda, z.tp34_8_eda, z.tp34_9_eda,
                  z.tp51_13_ed, z.tp51primar, z.tp51secund, z.tp51superi, z.tp51postgr,
                  d.departamento AS departamento_nombre, d.municipio AS municipio_nombre
             FROM ${MANZANAS_TABLE} z
             LEFT JOIN ${DIVIPOLA_TABLE} d ON d.cod_mpio = z.mpio_cdpmp
            WHERE z.geom && ST_Expand(p.g, ${PREFILTER_DEG * Math.max(1, radius / 50)})
              AND ST_DWithin(z.geom::geography, p.g::geography, $3)
            ORDER BY ST_Contains(z.geom, p.g) DESC, ST_Distance(z.geom::geography, p.g::geography)
            LIMIT 1) m ON true
        ORDER BY p.i`,
      [clean.map((p) => p.lat), clean.map((p) => p.lng), radius],
    );
    return rows.map((r, k) => this.toLookup(clean[k], r, maxAccuracy));
  }

  private toLookup(p: { lat: number; lng: number; accuracy: number | null }, r: any, maxAccuracy: number): ManzanaLookup {
    const precisionBaja = p.accuracy !== null && p.accuracy > maxAccuracy;
    if (!r?.cod_dane_a) {
      return { lat: p.lat, lng: p.lng, matchTipo: 'sin_cobertura', distanciaM: null, precisionBaja, manzana: null, estrato: null, vivienda: null, usoSuelo: null, servicios: null, poblacion: null };
    }
    return {
      lat: p.lat,
      lng: p.lng,
      matchTipo: r.exacto ? 'exacto' : 'cercano_50m',
      distanciaM: r.exacto ? 0 : Number(r.distancia),
      precisionBaja,
      manzana: {
        codigo: r.cod_dane_a,
        departamento: r.dpto_ccdgo,
        departamentoNombre: r.departamento_nombre ?? null,
        municipio: r.mpio_cdpmp,
        municipioNombre: r.municipio_nombre ?? null,
        clase: CLASES[r.clas_ccdgo] ?? 'resto',
        comuna: r.nmb_lc_cm || null,
        tipoComuna: r.tp_lc_cm || null,
        areaM2: r.area === null ? null : Math.round(Number(r.area)),
      },
      estrato: {
        predominante: r.estrato_predominante === null ? null : Number(r.estrato_predominante),
        pctPredominante: r.estrato_pct === null ? null : Number(r.estrato_pct),
        viviendas: {
          '1': n(r.tp19_ee_e1), '2': n(r.tp19_ee_e2), '3': n(r.tp19_ee_e3), '4': n(r.tp19_ee_e4), '5': n(r.tp19_ee_e5), '6': n(r.tp19_ee_e6),
          sin_estrato: n(r.tp19_ee_e9),
        },
      },
      vivienda: {
        viviendas: n(r.tvivienda), hogares: n(r.tp16_hog), personas: n(r.tp27_perso), densidad: r.densidad === null ? null : Number(r.densidad),
        casas: n(r.tp14_1_tip), apartamentos: n(r.tp14_2_tip), cuartos: n(r.tp14_3_tip), desocupadas: n(r.tp15_4_ocu), temporales: n(r.tp15_3_ocu),
      },
      usoSuelo: {
        residencial: n(r.tp9_1_uso), mixto: n(r.tp9_2_uso), noResidencial: n(r.tp9_3_uso),
        comercio: n(r.comercio), servicios: n(r.servicios_uso), industria: n(r.industria), institucional: n(r.tp9_3_5_no),
      },
      servicios: {
        viviendas: n(r.tvivienda), energia: n(r.tp19_ee_1), acueducto: n(r.tp19_acu_1), alcantarillado: n(r.tp19_alc_1),
        gasNatural: n(r.tp19_gas_1), recoleccionBasuras: n(r.tp19_recb1), internet: n(r.tp19_inte1),
      },
      poblacion: {
        hombres: n(r.tp32_1_sex),
        mujeres: n(r.tp32_2_sex),
        edad: {
          '0_9': n(r.tp34_1_eda), '10_19': n(r.tp34_2_eda), '20_29': n(r.tp34_3_eda), '30_39': n(r.tp34_4_eda), '40_49': n(r.tp34_5_eda),
          '50_59': n(r.tp34_6_eda), '60_69': n(r.tp34_7_eda), '70_79': n(r.tp34_8_eda), '80_mas': n(r.tp34_9_eda),
        },
        educacion: { ninguno: n(r.tp51_13_ed), primaria: n(r.tp51primar), secundaria: n(r.tp51secund), superior: n(r.tp51superi), posgrado: n(r.tp51postgr) },
      },
    };
  }

  private async assertAvailable() {
    if (this.available && this.available.ok && Date.now() - this.available.at < 600_000) return;
    const [row] = await this.ds.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [MANZANAS_TABLE]);
    this.available = { at: Date.now(), ok: !!row?.ok };
    if (!this.available.ok) throw new ServiceUnavailableException('La capa de manzanas del DANE aún no está cargada (tools/geo/cargar_manzanas_dane.py)');
  }
}
