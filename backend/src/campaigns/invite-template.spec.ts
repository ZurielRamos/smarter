import { BadRequestException } from '@nestjs/common';
import { CampaignsService } from './campaigns.service';
/** Reglas de las campañas de invitación: canal de WhatsApp de Meta y plantilla aprobada en ese canal. */
describe('Campañas de invitación: plantilla de Meta', () => {
  const inboxes: Record<string, any> = {
    meta: { id: 'meta', tenantId: 'T', channel: 'whatsapp', name: 'WA Frescas', wabaId: 'W1', accessToken: 'tok' },
    qr: { id: 'qr', tenantId: 'T', channel: 'whatsapp', name: 'WA QR', wabaId: null, accessToken: null },
    otra: { id: 'otra', tenantId: 'OTRA', channel: 'whatsapp', name: 'Ajena', wabaId: 'W2', accessToken: 'tok' },
    sms: { id: 'sms', tenantId: 'T', channel: 'sms', name: 'SMS', wabaId: null, accessToken: null },
  };
  const templates = [{ name: 'invitacion', language: 'es', status: 'APPROVED', category: 'MARKETING', components: [{ type: 'BODY', text: 'Hola {{1}}, te invitamos a {{2}}' }] }];
  const campaigns: Record<string, any> = {};
  const repo = { findOneByOrFail: async ({ id }: any) => campaigns[id], update: jest.fn(async (id: string, ch: any) => Object.assign(campaigns[id], ch)), save: async (c: any) => c };
  const getTemplates = jest.fn(async () => templates);
  const svc = new CampaignsService(repo as any, {} as any, {} as any, {} as any, {} as any, {} as any, { findOneBy: async ({ id }: any) => inboxes[id] ?? null } as any, {} as any, {} as any, { getTemplates } as any, {} as any, {} as any, {} as any, {} as any);
  const ok = { '1': 'firstName', '2': 'city' };
  it('acepta un canal de Meta de la cuenta con una plantilla aprobada y sus variables asignadas', async () => {
    await expect(svc.assertMetaTemplate('T', 'meta', 'invitacion', 'es', ok)).resolves.toEqual({ category: 'MARKETING' });
    expect(getTemplates).toHaveBeenCalledWith({ metaToken: 'tok', metaBusinessId: 'W1' });
  });
  it.each([
    ['canal QR (sin Meta)', 'qr', 'invitacion', ok, 'conectado con Meta'],
    ['canal de otra cuenta', 'otra', 'invitacion', ok, 'conectado con Meta'],
    ['canal que no es WhatsApp', 'sms', 'invitacion', ok, 'conectado con Meta'],
    ['sin plantilla', 'meta', null, ok, 'Elige la plantilla'],
    ['plantilla no aprobada en el canal', 'meta', 'otra', ok, 'no está aprobada'],
    ['variable sin asignar', 'meta', 'invitacion', { '1': 'firstName' }, '{{2}}'],
  ])('rechaza: %s', async (_c, inbox, tpl, mapping, msg) => {
    await expect(svc.assertMetaTemplate('T', inbox as string, tpl as any, 'es', mapping as any)).rejects.toThrow(msg as string);
  });
  it('una campaña de invitación no se puede pasar a otro canal ni quedar sin plantilla', async () => {
    campaigns.c1 = { id: 'c1', tenantId: 'T', purpose: 'network_invite', channel: 'whatsapp', inboxId: 'meta', whatsappTemplateName: 'invitacion', whatsappTemplateLanguage: 'es', whatsappVariableMapping: ok };
    await expect(svc.update('c1', { channel: 'sms' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.update('c1', { inboxId: 'qr' })).rejects.toThrow('conectado con Meta');
    await expect(svc.update('c1', { whatsappTemplateName: '' })).rejects.toThrow('Elige la plantilla');
    expect(repo.update).not.toHaveBeenCalled();
    await svc.update('c1', { name: 'Otro nombre' });
    expect(campaigns.c1.name).toBe('Otro nombre');
  });
  it('las demás campañas no cambian', async () => {
    campaigns.c2 = { id: 'c2', tenantId: 'T', purpose: null, channel: 'whatsapp', inboxId: 'qr' };
    await svc.update('c2', { channel: 'sms' });
    expect(campaigns.c2.channel).toBe('sms');
  });
});
