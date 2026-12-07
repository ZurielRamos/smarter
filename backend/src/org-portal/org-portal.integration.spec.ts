/**
 * Portal de la organización. Requiere base de pruebas:
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/smarter_test npx jest org-portal
 */
import 'reflect-metadata';
jest.mock('../etl/file-store.service', () => ({ FileStoreService: class FileStoreService {} }));
jest.mock('../etl/etl.service', () => ({ EtlService: class EtlService {} }));
import { DataSource } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import { openTestDb, testDbEnabled, TestDb } from '../reclutamiento/testing/test-db';
import { Tenant } from '../tenants/tenant.entity';
import { OrgPortalService } from './org-portal.service';
const suite = testDbEnabled ? describe : describe.skip;
suite('Portal de la organización (PostgreSQL)', () => {
  let db: TestDb;
  let ds: DataSource;
  let portal: OrgPortalService;
  let ORG: Tenant;
  let PROJECT: Tenant;
  let verified = { channel: 'email', destination: 'ana@x.co' };
  const otp = {
    normalizeDestination: (channel: string, raw: string) => (channel === 'email' ? raw.trim().toLowerCase() : raw.replace(/\D/g, '')),
    requestWithConfig: jest.fn(async () => ({ otpId: 'otp-1', channel: 'email', maskedDestination: 'a***@x.co', expiresInSec: 600 })),
    verify: jest.fn(async () => verified),
  };
  const person = async (data: Record<string, unknown>, opts: { surveyUser?: number; status?: string } = {}) => {
    const cols = Object.keys(data);
    const [r] = await ds.query(`INSERT INTO clients (tenant_id, ${cols.join(', ')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING id`, [ORG.id, ...cols.map((c) => data[c])]);
    if (opts.surveyUser) await ds.query(`INSERT INTO survey_contact_links (tenant_id, survey_user_id, record_id) VALUES ($1, $2, $3)`, [ORG.id, opts.surveyUser, r.id]);
    if (opts.status) {
      await ds.query(
        `INSERT INTO project_members (organization_tenant_id, master_record_id, project_tenant_id, status, contract_type, contract_accepted_at) VALUES ($1, $2, $3, $4, 3, '2026-03-01T15:00:00Z')`,
        [ORG.id, r.id, PROJECT.id, opts.status],
      );
    }
    return r.id as string;
  };
  beforeAll(async () => {
    db = await openTestDb();
    ds = db.ds;
    const t = ds.getRepository(Tenant);
    ORG = await t.save(t.create({ name: 'Research Central', slug: 'rc-op', isOrganization: true } as any) as unknown as Tenant);
    PROJECT = await t.save(t.create({ name: 'Frescas 2026', slug: 'frescas-op' } as any) as unknown as Tenant);
    await t.save(t.create({ name: 'Normal', slug: 'normal-op' } as any));
    portal = new OrgPortalService(t, ds, new JwtService({ secret: 'test' }), otp as any);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    for (const table of ['project_members', 'survey_contact_links', 'clients']) await ds.query(`DELETE FROM ${table}`);
    otp.requestWithConfig.mockClear();
    verified = { channel: 'email', destination: 'ana@x.co' };
  });

  it('solo existe para cuentas organización', async () => {
    await expect(portal.info('rc-op')).resolves.toMatchObject({ name: 'Research Central', channels: ['email'] });
    await expect(portal.info('normal-op')).rejects.toThrow('Portal no encontrado');
  });

  it('entra quien tiene usuario en Survey y contrato enviado: ve sus datos y sus proyectos', async () => {
    await person({ first_name: 'Ana', full_name: 'Ana Gómez', email: 'ana@x.co', document_number: '1032', city: 'Medellín' }, { surveyUser: 10, status: 'contract_signed' });
    await expect(portal.request('rc-op', 'email', ' ANA@x.co ')).resolves.toMatchObject({ otpId: 'otp-1' });
    const r = await portal.verify('rc-op', 'otp-1', '123456');
    expect(r.person).toMatchObject({ name: 'Ana Gómez', documentNumber: '1032', city: 'Medellín' });
    expect(r.projects).toEqual([expect.objectContaining({ name: 'Frescas 2026', statusLabel: 'Contrato firmado', contractType: 'Encuestador independiente' })]);
    const me = await portal.me('rc-op', r.portalToken);
    expect(me.person.name).toBe('Ana Gómez');
    // El token de una organización no sirve en otra cuenta ni si deja de cumplir.
    await expect(portal.me('normal-op', r.portalToken)).rejects.toThrow('Portal no encontrado');
    await ds.query(`UPDATE project_members SET status = 'withdrawn'`);
    await expect(portal.me('rc-op', r.portalToken)).rejects.toThrow('solo para encuestadores');
  });

  it.each([
    ['no está en la central', null],
    ['no tiene usuario en Survey', { status: 'contract_sent' }],
    ['solo está registrada', { surveyUser: 11, status: 'registered' }],
    ['solo invitada', { surveyUser: 12, status: 'invited' }],
  ])('no entra si %s: no se envía código', async (_c, opts) => {
    if (opts) await person({ first_name: 'P', email: 'ana@x.co' }, opts as any);
    await expect(portal.request('rc-op', 'email', 'ana@x.co')).rejects.toThrow('solo para encuestadores');
    expect(otp.requestWithConfig).not.toHaveBeenCalled();
    await expect(portal.verify('rc-op', 'otp-1', '123456')).rejects.toThrow('solo para encuestadores');
  });

  it('por teléfono, con o sin indicativo; solo si el canal está habilitado', async () => {
    await person({ first_name: 'Luis', phone: '3005556666', country_code: '+57' }, { surveyUser: 20, status: 'contract_sent' });
    await expect(portal.request('rc-op', 'phone', '573005556666')).rejects.toThrow('no permitido');
    const inbox = await ds.query(`INSERT INTO inboxes (tenant_id, name, channel) VALUES ($1, 'WA', 'whatsapp') RETURNING id`, [ORG.id]);
    await portal.saveConfig(ORG.id, { verificationChannel: 'both', whatsappInboxId: inbox[0].id, whatsappTemplateName: 'codigo' });
    await expect(portal.request('rc-op', 'phone', '+57 300 555 6666')).resolves.toMatchObject({ otpId: 'otp-1' });
    verified = { channel: 'phone', destination: '3005556666' };
    await expect(portal.verify('rc-op', 'otp-1', '1')).resolves.toMatchObject({ person: expect.objectContaining({ phone: '3005556666' }) });
  });

  it('configuración: WhatsApp exige canal y plantilla; solo en organizaciones', async () => {
    await expect(portal.saveConfig(ORG.id, { verificationChannel: 'phone' })).rejects.toThrow('plantilla de Meta');
    const saved = await portal.saveConfig(ORG.id, { title: ' Portal RC ', verificationChannel: 'email' });
    expect(saved).toMatchObject({ title: 'Portal RC', verificationChannel: 'email', slug: 'rc-op' });
    await expect(portal.getConfig(PROJECT.id)).rejects.toThrow('solo para cuentas organización');
  });
});
