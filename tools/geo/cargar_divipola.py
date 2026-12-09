#!/usr/bin/env python3
"""
Carga la DIVIPOLA del DANE (departamentos y municipios con su código y nombre) en `geo.divipola_municipios`.
Fuente: datos.gov.co, conjunto gdxc-w37w («DIVIPOLA - Códigos municipios»). Se puede repetir: actualiza lo que cambie.

Uso (desde la raíz del repo; lee la conexión de backend/.env):
  python3 tools/geo/cargar_divipola.py            # descarga y carga
  python3 tools/geo/cargar_divipola.py --file divipola.json
Requiere: pip install psycopg2-binary
"""
import argparse
import json
import os
import urllib.request

import psycopg2

URL = "https://www.datos.gov.co/resource/gdxc-w37w.json?$limit=5000"


def load_env(path):
    env = {}
    if os.path.exists(path):
        for line in open(path, encoding="utf-8"):
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip().strip('"').strip("'")
    return env


def num(v):
    try:
        return float(str(v).replace(",", "."))
    except (TypeError, ValueError):
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--file", help="JSON ya descargado (si no, se descarga de datos.gov.co)")
    ap.add_argument("--env", default="backend/.env")
    args = ap.parse_args()
    if args.file:
        rows = json.load(open(args.file, encoding="utf-8"))
    else:
        with urllib.request.urlopen(URL, timeout=60) as r:
            rows = json.load(r)
    rows = [r for r in rows if r.get("cod_mpio") and r.get("nom_mpio")]
    if len(rows) < 1000:
        raise SystemExit(f"La DIVIPOLA trajo solo {len(rows)} municipios: no se carga")

    env = {**load_env(args.env), **os.environ}
    conn = psycopg2.connect(
        host=env["DB_HOST"], port=int(env.get("DB_PORT", 5432)), user=env["DB_USERNAME"],
        password=env["DB_PASSWORD"], dbname=env["DB_NAME"], application_name="carga-divipola",
    )
    cur = conn.cursor()
    cur.execute("CREATE SCHEMA IF NOT EXISTS geo")
    cur.execute(
        """CREATE TABLE IF NOT EXISTS geo.divipola_municipios (
             cod_mpio text PRIMARY KEY,
             cod_dpto text NOT NULL,
             departamento text NOT NULL,
             municipio text NOT NULL,
             tipo text,
             latitud double precision,
             longitud double precision,
             actualizado timestamptz NOT NULL DEFAULT now())"""
    )
    cur.execute("COMMENT ON TABLE geo.divipola_municipios IS 'DIVIPOLA DANE (datos.gov.co gdxc-w37w): código y nombre de departamentos y municipios'")
    for r in rows:
        cur.execute(
            """INSERT INTO geo.divipola_municipios (cod_mpio, cod_dpto, departamento, municipio, tipo, latitud, longitud)
               VALUES (%s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT (cod_mpio) DO UPDATE SET cod_dpto = EXCLUDED.cod_dpto, departamento = EXCLUDED.departamento,
                 municipio = EXCLUDED.municipio, tipo = EXCLUDED.tipo, latitud = EXCLUDED.latitud, longitud = EXCLUDED.longitud, actualizado = now()""",
            (r["cod_mpio"].strip(), r["cod_dpto"].strip(), r["dpto"].strip(), r["nom_mpio"].strip(), r.get("tipo_municipio"), num(r.get("latitud")), num(r.get("longitud"))),
        )
    conn.commit()
    cur.execute("SELECT count(*), count(DISTINCT cod_dpto) FROM geo.divipola_municipios")
    n, d = cur.fetchone()
    print(f"Listo: {n} municipios de {d} departamentos en geo.divipola_municipios")
    conn.close()


if __name__ == "__main__":
    main()
