/**
 * Consulta de ubicaciones contra manzanas del DANE. Requiere PostgreSQL con PostGIS:
 *   GEO_TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55434/geo_test npx jest geo.integration
 */
import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { GeoService } from './geo.service';
import { GeoEnrichmentService } from './geo-enrichment.service';
const url = process.env.GEO_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
suite('Manzanas del DANE (PostGIS)', () => {
  let ds: DataSource;
  let geo: GeoService;
  const COUNT_COLS = `tp19_ee_e1, tp19_ee_e2, tp19_ee_e3, tp19_ee_e4, tp19_ee_e5, tp19_ee_e6, tp19_ee_e9, tvivienda, tp16_hog, tp27_perso,
    tp14_1_tip, tp14_2_tip, tp14_3_tip, tp15_3_ocu, tp15_4_ocu, tp9_1_uso, tp9_2_uso, tp9_3_uso, tp9_2_1_mi, tp9_2_2_mi, tp9_2_3_mi,
    tp9_3_1_no, tp9_3_2_no, tp9_3_3_no, tp9_3_5_no, tp19_ee_1, tp19_acu_1, tp19_alc_1, tp19_gas_1, tp19_recb1, tp19_inte1,
    tp32_1_sex, tp32_2_sex, tp34_1_eda, tp34_2_eda, tp34_3_eda, tp34_4_eda, tp34_5_eda, tp34_6_eda, tp34_7_eda, tp34_8_eda, tp34_9_eda,
    tp51_13_ed, tp51primar, tp51secund, tp51superi, tp51postgr`;
  const square = (lng: number, lat: number, d: number) =>
    `ST_Multi(ST_SetSRID(ST_MakeEnvelope(${lng}, ${lat}, ${lng + d}, ${lat + d}), 4326))`;
  beforeAll(async () => {
    ds = new DataSource({ type: 'postgres', url });
    await ds.initialize();
    await ds.query('CREATE EXTENSION IF NOT EXISTS postgis');
    await ds.query('DROP SCHEMA IF EXISTS geo CASCADE');
    geo = new GeoService(ds);
  });
  afterAll(async () => {
    await ds?.query('DROP SCHEMA IF EXISTS geo CASCADE').catch(() => undefined);
    await ds?.destroy();
  });

  it('sin la capa cargada responde que no está disponible', async () => {
    await expect(geo.lookup([{ lat: 6.25, lng: -75.56 }])).rejects.toThrow('aún no está cargada');
  });

  describe('con manzanas', () => {
    beforeAll(async () => {
      await ds.query('CREATE SCHEMA geo');
      await ds.query(`CREATE TABLE geo.dane_manzanas (
        cod_dane_a text, dpto_ccdgo text, mpio_cdpmp text, clas_ccdgo text, nmb_lc_cm text, tp_lc_cm text, area double precision, densidad double precision,
        estrato_predominante smallint, estrato_pct numeric(5,1), ${COUNT_COLS.split(',').map((c) => `${c.trim()} integer`).join(', ')},
        geom geometry(MultiPolygon, 4326))`);
      await ds.query(`CREATE INDEX ON geo.dane_manzanas USING gist (geom)`);
      await ds.query(`CREATE TABLE geo.divipola_municipios (cod_mpio text PRIMARY KEY, cod_dpto text, departamento text, municipio text, tipo text)`);
      await ds.query(`INSERT INTO geo.divipola_municipios VALUES ('05001', '05', 'ANTIOQUIA', 'MEDELLÍN', 'Municipio')`);
      // Manzana A (~111 m de lado) en Medellín, estrato 3 predominante; manzana B a ~30 m al este.
      await ds.query(
        `INSERT INTO geo.dane_manzanas (cod_dane_a, dpto_ccdgo, mpio_cdpmp, clas_ccdgo, nmb_lc_cm, tp_lc_cm, area, estrato_predominante, estrato_pct,
           tp19_ee_e3, tp19_ee_e4, tvivienda, tp16_hog, tp27_perso, tp19_inte1, tp32_1_sex, tp32_2_sex, tp9_2_2_mi, tp9_3_2_no, geom)
         VALUES ('A', '05', '05001', '1', 'LAURELES', 'COMUNA', 12345, 3, 75.0, 30, 10, 40, 38, 100, 35, 48, 52, 2, 3, ${square(-75.5650, 6.2500, 0.001)}),
                ('B', '05', '05001', '1', NULL, NULL, 999, NULL, NULL, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ${square(-75.56373, 6.2500, 0.001)})`,
      );
      geo = new GeoService(ds);
    });

    it('punto dentro de una manzana: exacto, con estrato y datos del censo', async () => {
      const [r] = await geo.lookup([{ lat: 6.2505, lng: -75.5645, accuracy: 12 }]);
      expect(r).toMatchObject({
        matchTipo: 'exacto',
        distanciaM: 0,
        precisionBaja: false,
        manzana: { codigo: 'A', departamento: '05', departamentoNombre: 'ANTIOQUIA', municipio: '05001', municipioNombre: 'MEDELLÍN', clase: 'cabecera', comuna: 'LAURELES', areaM2: 12345 },
        estrato: { predominante: 3, pctPredominante: 75, viviendas: { '3': 30, '4': 10, '1': 0 } },
        vivienda: { viviendas: 40, hogares: 38, personas: 100 },
        servicios: { internet: 35 },
        poblacion: { hombres: 48, mujeres: 52 },
        usoSuelo: { comercio: 5 },
      });
    });

    it('punto en la calle (fuera de las manzanas): la más cercana dentro de 50 m', async () => {
      // Entre A (termina en -75.5640) y B (empieza en -75.56373): ~10 m al este de A.
      const [r] = await geo.lookup([{ lat: 6.2505, lng: -75.56391 }]);
      expect(r.matchTipo).toBe('cercano_50m');
      expect(r.manzana?.codigo).toBe('A');
      expect(r.distanciaM!).toBeGreaterThan(5);
      expect(r.distanciaM!).toBeLessThan(15);
    });

    it('lejos de cualquier manzana: sin cobertura; precisión baja se marca aparte', async () => {
      const [far, imprecise] = await geo.lookup([
        { lat: 6.30, lng: -75.60 },
        { lat: 6.2505, lng: -75.5645, accuracy: 120 },
      ]);
      expect(far).toMatchObject({ matchTipo: 'sin_cobertura', manzana: null, estrato: null });
      expect(imprecise).toMatchObject({ matchTipo: 'exacto', precisionBaja: true });
    });

    it('varios puntos conservan su orden; valida los datos de entrada', async () => {
      const r = await geo.lookup([{ lat: 6.30, lng: -75.60 }, { lat: 6.2505, lng: -75.5645 }, { lat: 6.2505, lng: -75.56320 }]);
      expect(r.map((x) => x.manzana?.codigo ?? null)).toEqual([null, 'A', 'B']);
      await expect(geo.lookup([])).rejects.toThrow('al menos un punto');
      await expect(geo.lookup([{ lat: 200, lng: 0 }])).rejects.toThrow('no válida');
      await expect(geo.lookup(Array.from({ length: 501 }, () => ({ lat: 6, lng: -75 })))).rejects.toThrow('Máximo 500');
    });

    it('respuestas con ubicación: escribe el cruce en las columnas geo_* y no vuelve a procesarlas', async () => {
      await ds.query(`DROP TABLE IF EXISTS survey_responses`);
      await ds.query(`CREATE TABLE survey_responses (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), response_data jsonb NOT NULL DEFAULT '{}', created_at timestamp NOT NULL DEFAULT now(),
        geo_match varchar(20), geo_distancia_m numeric(7,1), geo_precision_baja boolean, geo_manzana varchar(22), geo_departamento varchar(2),
        geo_departamento_nombre varchar(80), geo_municipio varchar(5), geo_municipio_nombre varchar(80), geo_clase varchar(20), geo_comuna varchar(80),
        geo_estrato smallint, geo_estrato_pct numeric(5,1), geo_viviendas int, geo_hogares int, geo_personas int, geo_pct_internet numeric(5,1),
        geo_detalle jsonb, geo_procesado_at timestamptz)`);
      const [inside] = await ds.query(`INSERT INTO survey_responses (response_data) VALUES ('{"q1":"a","__location__":{"lat":6.2505,"lng":-75.5645,"accuracy":10}}') RETURNING id`);
      const [far] = await ds.query(`INSERT INTO survey_responses (response_data) VALUES ('{"__location__":{"lat":6.30,"lng":-75.60,"accuracy":90}}') RETURNING id`);
      const [bad] = await ds.query(`INSERT INTO survey_responses (response_data) VALUES ('{"__location__":{"lat":"x"}}') RETURNING id`);
      const [none] = await ds.query(`INSERT INTO survey_responses (response_data) VALUES ('{"q1":"sin ubicación"}') RETURNING id`);
      const enrichment = new GeoEnrichmentService(ds, geo);
      expect(await enrichment.processBatch()).toBe(3);
      const get = async (id: string) => (await ds.query(`SELECT * FROM survey_responses WHERE id = $1`, [id]))[0];
      expect(await get(inside.id)).toMatchObject({
        geo_match: 'exacto', geo_distancia_m: '0.0', geo_precision_baja: false, geo_manzana: 'A', geo_departamento: '05',
        geo_departamento_nombre: 'ANTIOQUIA', geo_municipio: '05001', geo_municipio_nombre: 'MEDELLÍN', geo_clase: 'cabecera', geo_comuna: 'LAURELES',
        geo_estrato: 3, geo_estrato_pct: '75.0', geo_viviendas: 40, geo_hogares: 38, geo_personas: 100, geo_pct_internet: '87.5',
      });
      expect((await get(inside.id)).geo_detalle.estrato.viviendas['3']).toBe(30);
      expect(await get(far.id)).toMatchObject({ geo_match: 'sin_cobertura', geo_precision_baja: true, geo_estrato: null, geo_manzana: null });
      expect(await get(bad.id)).toMatchObject({ geo_match: 'error' });
      expect((await get(none.id)).geo_procesado_at).toBeNull();
      expect(await enrichment.processBatch()).toBe(0);
    });
  });
});
