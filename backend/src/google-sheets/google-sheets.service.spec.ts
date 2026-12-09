import { generateKeyPairSync } from 'crypto';
import { GoogleSheetsService, columnLetter, parseSheetId } from './google-sheets.service';

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const ACCOUNT = { type: 'service_account', client_email: 'bot@test.iam.gserviceaccount.com', private_key: privateKey, token_uri: 'https://oauth2.example/token' };

describe('GoogleSheetsService', () => {
  const realFetch = global.fetch;
  let calls: { url: string; init?: any }[];
  let respond: (url: string) => { status: number; body: any };
  beforeEach(() => {
    process.env.GOOGLE_SERVICE_ACCOUNT_JSON = Buffer.from(JSON.stringify(ACCOUNT)).toString('base64');
    delete process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
    calls = [];
    global.fetch = jest.fn(async (url: any, init?: any) => {
      calls.push({ url: String(url), init });
      if (String(url) === ACCOUNT.token_uri) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 });
      const r = respond(String(url));
      return new Response(JSON.stringify(r.body), { status: r.status });
    }) as any;
  });
  afterAll(() => {
    global.fetch = realFetch;
    delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  });

  it('letras de columna e id de la hoja desde la URL', () => {
    expect([1, 26, 27, 52, 53, 214, 702, 703].map(columnLetter)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA', 'HF', 'ZZ', 'AAA']);
    expect(parseSheetId('https://docs.google.com/spreadsheets/d/165OeU1V-x_y/edit#gid=0')).toBe('165OeU1V-x_y');
    expect(() => parseSheetId('a b')).toThrow('no es válido');
  });

  it('lee una página de filas: valores por letra, sin filas vacías, y reutiliza el token', async () => {
    respond = () => ({
      status: 200,
      body: { valueRanges: [{ values: [['ID', 'Nombre', '', 'Estrato']] }, { values: [['U1', 'Ana', '', '3'], [], ['U3', '', 'x']] }] },
    });
    const g = new GoogleSheetsService();
    expect(g.enabled).toBe(true);
    expect(g.serviceEmail).toBe(ACCOUNT.client_email);
    const r = await g.rows('abc', "Frescas'26", 2, 3);
    expect(r.headers).toEqual([
      { letter: 'A', header: 'ID' },
      { letter: 'B', header: 'Nombre' },
      { letter: 'C', header: '' },
      { letter: 'D', header: 'Estrato' },
    ]);
    expect(r.rows).toEqual([
      { row: 2, values: { A: 'U1', B: 'Ana', D: '3' } },
      { row: 4, values: { A: 'U3', C: 'x' } },
    ]);
    expect(r.hasMore).toBe(true);
    const url = decodeURIComponent(calls[1].url);
    expect(url).toContain("ranges='Frescas''26'!1:1");
    expect(url).toContain("ranges='Frescas''26'!A2:ZZZ4");
    expect(calls[1].init.headers.Authorization).toBe('Bearer tok');
    // La aserción del token es un JWT firmado por la cuenta de servicio.
    const assertion = new URLSearchParams(calls[0].init.body).get('assertion')!;
    expect(JSON.parse(Buffer.from(assertion.split('.')[1], 'base64url').toString())).toMatchObject({ iss: ACCOUNT.client_email, aud: ACCOUNT.token_uri, scope: expect.stringContaining('spreadsheets.readonly') });
    await g.headers('abc', 'Hoja');
    expect(calls.filter((c) => c.url === ACCOUNT.token_uri)).toHaveLength(1);
  });

  it('explica los errores de Google: sin permiso, sin hoja, sin pestaña; y sin credenciales', async () => {
    const g = new GoogleSheetsService();
    respond = () => ({ status: 403, body: { error: { message: 'The caller does not have permission' } } });
    await expect(g.tabs('abc')).rejects.toThrow(`no está compartida con ${ACCOUNT.client_email}`);
    respond = () => ({ status: 404, body: { error: { message: 'Requested entity was not found.' } } });
    await expect(g.tabs('abc')).rejects.toThrow('No se encontró la hoja');
    respond = () => ({ status: 400, body: { error: { message: 'Unable to parse range: Nope!1:1' } } });
    await expect(g.headers('abc', 'Nope')).rejects.toThrow('No existe la pestaña «Nope»');
    delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    const off = new GoogleSheetsService();
    expect(off.enabled).toBe(false);
    await expect(off.tabs('abc')).rejects.toThrow('GOOGLE_SERVICE_ACCOUNT_JSON');
  });
});
