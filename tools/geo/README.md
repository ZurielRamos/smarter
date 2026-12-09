# Manzanas del DANE en PostGIS

Capa **MGN2018 integrado con CNPV2018, nivel manzana** (`MGN_ANM_MANZANA`) cargada en la tabla
`geo.dane_manzanas`, para validar la ubicación de las encuestas (estrato, municipio, uso del suelo, etc.).

- 504.996 manzanas de cabeceras municipales y centros poblados (no incluye el área rural dispersa).
- 108 columnas del censo (nombres en minúsculas; significado en
  `Diccionario_Datos_Niveles_Variables_MGN_CNPV2018Int.xlsx`) más:
  - `estrato_predominante`: estrato 1–6 con más viviendas (`tp19_ee_e1`…`tp19_ee_e6`); NULL si no hay; en empate, el menor.
  - `estrato_pct`: % de las viviendas con estrato que tiene el predominante.
  - `geom`: `MultiPolygon` en EPSG:4326 (la capa viene en MAGNA-SIRGAS, EPSG:4686, equivalente a WGS84 a menos de 1 m).
- Índices: GIST en `geom`, único en `cod_dane_a`, y por municipio (`mpio_cdpmp`).
- El esquema `geo` no lo maneja TypeORM. Para quitarlo: `DROP SCHEMA geo CASCADE;`

Los archivos del shapefile (1,4 GB) no se versionan (`.gitignore`). Para cargarlos en otro ambiente:

```bash
pip install pyshp shapely psycopg2-binary
python3 tools/geo/cargar_manzanas_dane.py --shp SHP_MGN2018_INTGRD_MANZ/MGN_ANM_MANZANA.shp           # simulación
python3 tools/geo/cargar_manzanas_dane.py --shp SHP_MGN2018_INTGRD_MANZ/MGN_ANM_MANZANA.shp --apply   # carga (se reanuda si se corta)
```

## Consultas de ejemplo

Manzana de un punto (lng, lat), con respaldo a la más cercana dentro de 50 m:

```sql
WITH p AS (SELECT ST_SetSRID(ST_MakePoint(-75.5636, 6.2518), 4326) AS g)
SELECT m.cod_dane_a, m.mpio_cdpmp, m.nmb_lc_cm, m.estrato_predominante, m.estrato_pct, m.tvivienda,
       CASE WHEN ST_Contains(m.geom, p.g) THEN 'exacto' ELSE 'cercano_50m' END AS match_tipo,
       round(ST_Distance(m.geom::geography, p.g::geography)) AS distancia_m
  FROM p, geo.dane_manzanas m
 WHERE ST_DWithin(m.geom::geography, p.g::geography, 50)
 ORDER BY ST_Contains(m.geom, p.g) DESC, m.geom <-> p.g
 LIMIT 1;
```

Sin fila: `sin_cobertura`.
