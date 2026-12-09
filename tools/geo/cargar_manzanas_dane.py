#!/usr/bin/env python3
"""
Carga la capa de manzanas del DANE (MGN2018 integrado con CNPV2018, nivel manzana) en PostGIS.

Destino: tabla `geo.dane_manzanas` (esquema propio: TypeORM no la toca). Se cargan todas las columnas del
shapefile (en minúsculas), la geometría en EPSG:4326 y dos columnas calculadas:
  - estrato_predominante: estrato (1–6) con más viviendas; NULL si todos son 0. Si empatan, el menor.
  - estrato_pct: porcentaje de las viviendas con estrato informado (1–6) que tiene el predominante.

La capa viene en MAGNA-SIRGAS geográficas (EPSG:4686), que en la práctica coincide con WGS84 (diferencia
menor a 1 m): se guarda como EPSG:4326 para cruzar directo con coordenadas de GPS.

Una sola conexión y lotes con COMMIT: no satura la base y, si se corta, se reanuda donde quedó.

Uso (desde la raíz del repo; lee la conexión de backend/.env):
  python3 tools/geo/cargar_manzanas_dane.py --shp SHP_MGN2018_INTGRD_MANZ/MGN_ANM_MANZANA.shp           # simulación
  python3 tools/geo/cargar_manzanas_dane.py --shp SHP_MGN2018_INTGRD_MANZ/MGN_ANM_MANZANA.shp --apply   # carga
Requiere: pip install pyshp shapely psycopg2-binary
Para quitarla: DROP SCHEMA geo CASCADE;
"""
import argparse
import csv
import io
import os
import sys
import time

import psycopg2
import shapefile
import shapely
from shapely.geometry import MultiPolygon, Polygon, shape as to_shape

TABLE = "geo.dane_manzanas"
ESTRATOS = [f"TP19_EE_E{i}" for i in range(1, 7)]
# Columnas decimales (el resto de las numéricas son conteos: enteros).
DOUBLE_COLS = {"AREA", "LATITUD", "LONGITUD", "DENSIDAD", "SHAPE_LENG", "SHAPE_AREA"}


def load_env(path):
    env = {}
    if os.path.exists(path):
        for line in open(path, encoding="utf-8"):
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip().strip('"').strip("'")
    return env


def column_types(fields):
    out = []
    for name, ftype, size, _dec in fields:
        up = name.upper()
        if ftype == "C":
            out.append((name.lower(), "text"))
        elif up in DOUBLE_COLS:
            out.append((name.lower(), "double precision"))
        else:
            out.append((name.lower(), "integer"))
    return out


def predominant(rec, idx):
    counts = [float(rec[idx[k]] or 0) for k in ESTRATOS]
    total = sum(counts)
    if total <= 0:
        return None, None
    best = max(range(6), key=lambda i: (counts[i], -i))  # en empate, el menor
    return best + 1, round(100.0 * counts[best] / total, 1)


def to_cell(value, kind):
    if value is None or value == "":
        return ""
    if kind == "integer":
        return str(int(round(float(value))))
    if kind == "double precision":
        return repr(float(value))
    return str(value).strip()


def multipolygon_ewkb(geo_interface):
    g = to_shape(geo_interface)
    if isinstance(g, Polygon):
        g = MultiPolygon([g])
    g = shapely.set_srid(g, 4326)
    return shapely.to_wkb(g, hex=True, include_srid=True)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--shp", required=True)
    ap.add_argument("--apply", action="store_true", help="Cargar (sin esto solo muestra el esquema y 3 registros)")
    ap.add_argument("--batch", type=int, default=2000)
    ap.add_argument("--env", default="backend/.env")
    args = ap.parse_args()

    reader = shapefile.Reader(args.shp, encoding="latin1")
    fields = [f for f in reader.fields if f[0] != "DeletionFlag"]
    names = [f[0] for f in fields]
    idx = {n: i for i, n in enumerate(names)}
    cols = column_types(fields)
    total = len(reader)
    print(f"{total} manzanas, {len(fields)} columnas, tipo de geometría {reader.shapeTypeName}")

    if not args.apply:
        print("Columnas:", ", ".join(f"{c} {t}" for c, t in cols))
        for i in range(3):
            sr = reader.shapeRecord(i)
            est, pct = predominant(sr.record, idx)
            print(f"  {sr.record[idx['COD_DANE_A']]}: estrato_predominante={est} ({pct}%), viviendas={sr.record[idx['TVIVIENDA']]}")
        print("Simulación: no se escribió nada. Usa --apply para cargar.")
        return

    env = {**load_env(args.env), **os.environ}
    conn = psycopg2.connect(
        host=env["DB_HOST"], port=int(env.get("DB_PORT", 5432)), user=env["DB_USERNAME"],
        password=env["DB_PASSWORD"], dbname=env["DB_NAME"], application_name="carga-manzanas-dane",
    )
    cur = conn.cursor()
    cur.execute("CREATE EXTENSION IF NOT EXISTS postgis")
    cur.execute("CREATE SCHEMA IF NOT EXISTS geo")
    ddl = ",\n  ".join(f"{c} {t}" for c, t in cols)
    cur.execute(
        f"""CREATE TABLE IF NOT EXISTS {TABLE} (
  {ddl},
  estrato_predominante smallint,
  estrato_pct numeric(5,1),
  geom geometry(MultiPolygon, 4326) NOT NULL
)"""
    )
    cur.execute(f"COMMENT ON TABLE {TABLE} IS 'Manzanas DANE MGN2018 integrado con CNPV2018 (MGN_ANM_MANZANA). Diccionario: Diccionario_Datos_Niveles_Variables_MGN_CNPV2018Int.xlsx'")
    conn.commit()

    cur.execute(f"SELECT count(*) FROM {TABLE}")
    done = cur.fetchone()[0]
    if done:
        print(f"Reanudando: ya hay {done} manzanas cargadas")
    copy_cols = [c for c, _ in cols] + ["estrato_predominante", "estrato_pct", "geom"]
    copy_sql = f"COPY {TABLE} ({', '.join(copy_cols)}) FROM STDIN WITH (FORMAT csv, NULL '')"
    kinds = [t for _, t in cols]

    started = time.time()
    buf = io.StringIO()
    writer = csv.writer(buf)
    pending = 0
    for i, sr in enumerate(reader.iterShapeRecords(), start=0):
        if i < done:
            continue
        rec = sr.record
        est, pct = predominant(rec, idx)
        row = [to_cell(rec[j], kinds[j]) for j in range(len(cols))]
        row += ["" if est is None else str(est), "" if pct is None else str(pct), multipolygon_ewkb(sr.shape.__geo_interface__)]
        writer.writerow(row)
        pending += 1
        if pending >= args.batch:
            buf.seek(0)
            cur.copy_expert(copy_sql, buf)
            conn.commit()
            loaded = i + 1
            rate = (loaded - done) / max(1e-6, time.time() - started)
            print(f"{loaded}/{total} ({100 * loaded / total:.1f} %), {rate:.0f}/s, faltan ~{(total - loaded) / max(rate, 1) / 60:.1f} min", flush=True)
            buf = io.StringIO()
            writer = csv.writer(buf)
            pending = 0
    if pending:
        buf.seek(0)
        cur.copy_expert(copy_sql, buf)
        conn.commit()

    print("Índices y validación de geometrías…", flush=True)
    cur.execute(f"UPDATE {TABLE} SET geom = ST_Multi(ST_CollectionExtract(ST_MakeValid(geom), 3)) WHERE NOT ST_IsValid(geom)")
    print(f"  geometrías corregidas: {cur.rowcount}", flush=True)
    conn.commit()
    cur.execute(f"CREATE INDEX IF NOT EXISTS dane_manzanas_geom_gist ON {TABLE} USING gist (geom)")
    cur.execute(f"CREATE UNIQUE INDEX IF NOT EXISTS dane_manzanas_cod_dane ON {TABLE} (cod_dane_a)")
    cur.execute(f"CREATE INDEX IF NOT EXISTS dane_manzanas_mpio ON {TABLE} (mpio_cdpmp)")
    conn.commit()
    cur.execute(f"ANALYZE {TABLE}")
    conn.commit()
    cur.execute(f"SELECT count(*), pg_size_pretty(pg_total_relation_size('{TABLE}')) FROM {TABLE}")
    n, size = cur.fetchone()
    print(f"Listo: {n} manzanas en {TABLE} ({size})")
    conn.close()


if __name__ == "__main__":
    sys.exit(main())
