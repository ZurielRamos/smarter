import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { readFileSync } from 'fs';
import { SignJWT, importPKCS8 } from 'jose';

const SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const API = 'https://sheets.googleapis.com/v4/spreadsheets';
const TIMEOUT_MS = 30_000;

interface ServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}
export interface SheetHeader {
  letter: string;
  header: string;
}
export interface SheetTab {
  title: string;
  index: number;
  rows: number | null;
  columns: number | null;
}

/** Letra de la columna n (1 → A, 27 → AA). */
export function columnLetter(n: number): string {
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - r - 1) / 26);
  }
  return s;
}

/** Id de la hoja a partir del id o de la URL completa. Lanza si no es válido. */
export function parseSheetId(raw: string): string {
  const v = (raw ?? '').trim();
  const id = v.match(/\/spreadsheets\/d\/([^/?#]+)/)?.[1] ?? v;
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) throw new BadRequestException('El id de la hoja no es válido');
  return id;
}

/**
 * Lectura directa de Google Sheets con una cuenta de servicio (la misma que usaba Survey). Credenciales en
 * GOOGLE_SERVICE_ACCOUNT_JSON (el JSON, tal cual o en base64) o GOOGLE_SERVICE_ACCOUNT_FILE (ruta al JSON).
 * La hoja debe estar compartida con el correo de la cuenta de servicio. Solo lectura.
 */
@Injectable()
export class GoogleSheetsService {
  private readonly logger = new Logger(GoogleSheetsService.name);
  private account: ServiceAccount | null | undefined;
  private token: { value: string; expiresAt: number } | null = null;

  /** ¿Hay credenciales configuradas? */
  get enabled(): boolean {
    return !!this.credentials();
  }

  get serviceEmail(): string | null {
    return this.credentials()?.client_email ?? null;
  }

  /** Título de la hoja y sus pestañas. */
  async tabs(sheetId: string): Promise<{ sheetId: string; title: string; tabs: SheetTab[] }> {
    const id = parseSheetId(sheetId);
    const body = await this.get(`${API}/${id}?fields=${encodeURIComponent('properties.title,sheets.properties')}`);
    return {
      sheetId: id,
      title: String(body?.properties?.title ?? ''),
      tabs: (body?.sheets ?? []).map((s: any) => ({
        title: String(s.properties?.title ?? ''),
        index: Number(s.properties?.index ?? 0),
        rows: s.properties?.gridProperties?.rowCount ?? null,
        columns: s.properties?.gridProperties?.columnCount ?? null,
      })),
    };
  }

  /** Cabecera (fila 1) de una pestaña: solo las columnas con título. */
  async headers(sheetId: string, sheet: string): Promise<SheetHeader[]> {
    const id = parseSheetId(sheetId);
    const body = await this.get(`${API}/${id}/values/${encodeURIComponent(`${this.tab(sheet)}!1:1`)}`, sheet);
    return this.headerRow(body?.values).filter((h) => h.header !== '');
  }

  /**
   * Una página de filas (desde la fila `from`, `limit` filas) con los valores como se ven en la hoja. Las filas
   * totalmente vacías no se devuelven; cada valor va por letra de columna. Trae también la cabecera.
   */
  async rows(sheetId: string, sheet: string, from: number, limit: number): Promise<{ headers: SheetHeader[]; rows: { row: number; values: Record<string, string> }[]; hasMore: boolean }> {
    const id = parseSheetId(sheetId);
    const start = Math.max(2, Math.floor(from));
    const size = Math.min(Math.max(1, Math.floor(limit)), 1000);
    const t = this.tab(sheet);
    const qs = new URLSearchParams({ valueRenderOption: 'FORMATTED_VALUE', majorDimension: 'ROWS' });
    qs.append('ranges', `${t}!1:1`);
    qs.append('ranges', `${t}!A${start}:ZZZ${start + size - 1}`);
    const body = await this.get(`${API}/${id}/values:batchGet?${qs.toString()}`, sheet);
    const [head, data] = body?.valueRanges ?? [];
    const values: unknown[][] = Array.isArray(data?.values) ? data.values : [];
    const rows: { row: number; values: Record<string, string> }[] = [];
    values.forEach((row, k) => {
      const out: Record<string, string> = {};
      (Array.isArray(row) ? row : []).forEach((v, i) => {
        const s = v === null || v === undefined ? '' : String(v);
        if (s !== '') out[columnLetter(i + 1)] = s;
      });
      if (Object.keys(out).length) rows.push({ row: start + k, values: out });
    });
    return { headers: this.headerRow(head?.values), rows, hasMore: values.length >= size };
  }

  // ── Internos ──

  private headerRow(values: unknown): SheetHeader[] {
    const row = Array.isArray(values) && Array.isArray(values[0]) ? (values[0] as unknown[]) : [];
    return row.map((h, i) => ({ letter: columnLetter(i + 1), header: String(h ?? '').trim() }));
  }

  private tab(sheet: string) {
    const name = (sheet ?? '').trim();
    if (!name) throw new BadRequestException('Falta el nombre de la pestaña');
    return `'${name.replace(/'/g, "''")}'`;
  }

  private credentials(): ServiceAccount | null {
    if (this.account !== undefined) return this.account;
    let raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim() || '';
    const file = process.env.GOOGLE_SERVICE_ACCOUNT_FILE?.trim();
    try {
      if (!raw && file) raw = readFileSync(file, 'utf8');
      if (raw && !raw.startsWith('{')) raw = Buffer.from(raw, 'base64').toString('utf8');
      const parsed = raw ? JSON.parse(raw) : null;
      this.account = parsed?.client_email && parsed?.private_key ? parsed : null;
      if (raw && !this.account) this.logger.error('GOOGLE_SERVICE_ACCOUNT_*: el JSON no tiene client_email y private_key');
    } catch (err) {
      this.logger.error(`GOOGLE_SERVICE_ACCOUNT_*: no se pudo leer (${(err as Error).message})`);
      this.account = null;
    }
    return this.account ?? null;
  }

  /** Token de acceso (JWT de la cuenta de servicio → OAuth), reutilizado hasta un minuto antes de vencer. */
  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    const sa = this.credentials();
    if (!sa) throw new ServiceUnavailableException('Smarter no tiene configurado el acceso a Google Sheets (GOOGLE_SERVICE_ACCOUNT_JSON)');
    const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
    const key = await importPKCS8(sa.private_key, 'RS256');
    const now = Math.floor(Date.now() / 1000);
    const assertion = await new SignJWT({ scope: SCOPE })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(sa.client_email)
      .setAudience(tokenUri)
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(key);
    const res = await fetch(tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) throw new ServiceUnavailableException(`Google no aceptó la cuenta de servicio: ${body.error_description || body.error || res.status}`);
    this.token = { value: body.access_token, expiresAt: Date.now() + Number(body.expires_in ?? 3600) * 1000 };
    return this.token.value;
  }

  private async get(url: string, sheet?: string): Promise<any> {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${await this.accessToken()}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body: any = await res.json().catch(() => ({}));
    if (res.ok) return body;
    const msg = String(body?.error?.message ?? '');
    if (res.status === 401) this.token = null;
    if (res.status === 403) throw new BadRequestException(`La hoja no está compartida con ${this.serviceEmail}.`);
    if (res.status === 404) throw new BadRequestException('No se encontró la hoja. Verifica el id.');
    if (res.status === 400 && /parse range/i.test(msg)) throw new BadRequestException(`No existe la pestaña «${sheet}» en la hoja.`);
    throw new ServiceUnavailableException(`Error de Google Sheets (${res.status}): ${msg.slice(0, 300)}`);
  }
}
