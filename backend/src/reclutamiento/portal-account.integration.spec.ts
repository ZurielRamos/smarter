/**
 * Cuenta de la plataforma de encuestadores sobre PostgreSQL real (correo y WhatsApp simulados).
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55433/smarter_test npx jest portal-account
 */
import 'reflect-metadata';
jest.mock('../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../etl/etl.service', () => ({ EtlService: class EtlService {} }));
import { DataSource } from 'typeorm';
import { openTestDb, testDbEnabled, TestDb } from './testing/test-db';
import { Tenant } from '../tenants/tenant.entity';
import { ClientRecord } from '../records/record.entity';
import { Inbox } from '../chats/inbox.entity';
import { PortalAccountToken, PortalCredential } from './entities/portal-account.entity';
import { assertPasswordPolicy, PortalAccountService } from './portal-account.service';

const suite = testDbEnabled ? describe : describe.skip;

suite('Cuenta de la plataforma de encuestadores (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let svc: PortalAccountService;
  let ORG: Tenant;
  const sent: { to: string; subject: string; text?: string }[] = [];
  const mail = { sendRaw: jest.fn(async (m: any) => void sent.push(m)) };
  const otp = { requestWithConfig: jest.fn(async () => ({ otpId: 'otp-1' })), verify: jest.fn() };
  const linkFrom = (text?: string) => /token=([A-Za-z0-9_\-%]+)/.exec(text ?? '')![1];

  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    ORG = await ds.getRepository(Tenant).save(
      ds.getRepository(Tenant).create({ name: 'Research Central', slug: 'rc', isOrganization: true, orgPortalConfig: { platformUrl: 'https://encuestadores.example.com' } } as any) as unknown as Tenant,
    );
    svc = new PortalAccountService(ds, ds.getRepository(PortalCredential), ds.getRepository(PortalAccountToken), ds.getRepository(Inbox), mail as any, otp as any, {} as any, {} as any);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    sent.length = 0;
    await ds.query('DELETE FROM portal_account_tokens');
    await ds.query('DELETE FROM portal_credentials');
    await ds.query('DELETE FROM clients');
  });
  const person = () =>
    ds.getRepository(ClientRecord).save(ds.getRepository(ClientRecord).create({ tenantId: ORG.id, firstName: 'Ana María', documentNumber: '1.020.304.050', email: 'ana@mail.com', phone: '3001234567' } as any) as unknown as ClientRecord);

  it('al registrarse sin contraseña recibe el enlace; con él crea la contraseña, el enlace queda usado y puede entrar', async () => {
    const p = await person();
    const r = await svc.afterApplication(ORG, p.id);
    expect(r).toEqual({ hasPassword: false, passwordLink: true, sentTo: { email: 'an***@mail.com' } });
    expect(sent[0].subject).toContain('Confirma tu cuenta');
    expect(sent[0].text).toContain('https://encuestadores.example.com/portal/contrasena?token=');
    const token = decodeURIComponent(linkFrom(sent[0].text));
    // En la base solo queda el hash.
    expect(JSON.stringify(await ds.query('SELECT * FROM portal_account_tokens'))).not.toContain(token);

    expect(await svc.checkToken(ORG, token)).toEqual({ purpose: 'setup', name: 'Ana' });
    await expect(svc.setPassword(ORG, token, '1234')).rejects.toThrow('6 dígitos');
    await expect(svc.setPassword(ORG, token, '123456')).rejects.toThrow('menos obvia');
    expect(await svc.setPassword(ORG, token, '482913')).toEqual({ recordId: p.id, name: 'Ana' });
    expect(sent.at(-1)!.subject).toContain('Bienvenido');
    await expect(svc.setPassword(ORG, token, '739104')).rejects.toThrow('no es válido');

    expect(await svc.login(ORG, '1020304050', '482913')).toEqual({ recordId: p.id, name: 'Ana' });
    await expect(svc.login(ORG, '1020304050', 'mala')).rejects.toThrow('incorrectos');
    await expect(svc.login(ORG, '99999999', '482913')).rejects.toThrow('incorrectos');

    // Ya con contraseña, actualizar los datos manda el agradecimiento, no otro enlace.
    const again = await svc.afterApplication(ORG, p.id);
    expect(again).toMatchObject({ hasPassword: true, passwordLink: false });
    expect(sent.at(-1)!.subject).toBe('Actualizamos tus datos');
  });

  it('bloquea tras 5 intentos fallidos', async () => {
    const p = await person();
    await svc.afterApplication(ORG, p.id);
    await svc.setPassword(ORG, decodeURIComponent(linkFrom(sent[0].text)), '482913');
    for (let i = 0; i < 5; i++) await expect(svc.login(ORG, '1020304050', 'mala')).rejects.toThrow('incorrectos');
    await expect(svc.login(ORG, '1020304050', '482913')).rejects.toThrow('Demasiados intentos');
  });

  it('restablecer: responde igual si el documento no existe; el enlace nuevo invalida el anterior', async () => {
    const p = await person();
    await svc.afterApplication(ORG, p.id);
    const setup = decodeURIComponent(linkFrom(sent[0].text));
    await svc.setPassword(ORG, setup, '482913');
    expect(await svc.forgotPassword(ORG, '55555555')).toEqual({ ok: true });
    const before = sent.length;
    expect(await svc.forgotPassword(ORG, '1020304050')).toEqual({ ok: true });
    expect(sent.length).toBe(before + 1);
    expect(sent.at(-1)!.subject).toContain('Restablece');
    const reset = decodeURIComponent(linkFrom(sent.at(-1)!.text));
    expect((await svc.checkToken(ORG, reset)).purpose).toBe('reset');
    await svc.setPassword(ORG, reset, '615027');
    await expect(svc.login(ORG, '1020304050', '482913')).rejects.toThrow('incorrectos');
    expect((await svc.login(ORG, '1020304050', '615027')).recordId).toBe(p.id);
  });

  it('sin dominio configurado no envía enlace (y el registro no falla)', async () => {
    const p = await person();
    const bare = { ...ORG, orgPortalConfig: {} } as Tenant;
    expect(await svc.afterApplication(bare, p.id)).toEqual({ hasPassword: false, passwordLink: false, sentTo: {} });
    expect(sent).toHaveLength(0);
  });

  it('valida la política de contraseña', () => {
    expect(() => assertPasswordPolicy('abc123')).toThrow('6 dígitos');
    expect(() => assertPasswordPolicy('1234567')).toThrow('6 dígitos');
    for (const p of ['000000', '999999', '123456', '654321', '890123', '345678']) expect(() => assertPasswordPolicy(p)).toThrow('menos obvia');
    expect(() => assertPasswordPolicy('482913')).not.toThrow();
  });
});
