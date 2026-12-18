import { ForbiddenException } from '@nestjs/common';

// ChatsService arrastra dependencias ESM que Jest no transforma; esta prueba no lo usa.
jest.mock('./chats.service', () => ({ ChatsService: class {} }));
import { ApiMirrorController } from './api-mirror.controller';

const admin = { isSuperAdmin: false, tenantRoles: [{ tenantId: 't1', role: 'admin', tenant: { slug: 'acme' } }] };
const agent = { isSuperAdmin: false, tenantRoles: [{ tenantId: 't1', role: 'agent', tenant: { slug: 'acme' } }] };

function setup(conversations: Array<{ id: string; createdAt: Date }>) {
  const where: unknown[] = [];
  const qb: Record<string, jest.Mock> = {};
  for (const k of ['where', 'andWhere', 'orderBy', 'addOrderBy', 'leftJoinAndSelect']) qb[k] = jest.fn((...a) => (where.push(a), qb));
  let take = 0;
  qb.take = jest.fn((n: number) => ((take = n), qb));
  qb.getMany = jest.fn(async () => conversations.slice(0, take));
  const ctrl = new ApiMirrorController(
    {} as never,
    { findOne: jest.fn() } as never,
    { findOne: jest.fn(async ({ where: w }: { where: { id: string } }) => (w.id === 'inbox-1' ? { id: 'inbox-1', tenantId: 't1' } : { id: w.id, tenantId: 'otro' })) } as never,
    { createQueryBuilder: () => qb, findOne: jest.fn() } as never,
    {} as never,
    { find: jest.fn(async () => []) } as never,
    { find: jest.fn(async () => []) } as never,
  );
  return { ctrl, where };
}

describe('ApiMirrorController', () => {
  it('solo administradores del tenant', async () => {
    const { ctrl } = setup([]);
    await expect(ctrl.conversations({ user: agent }, 'acme', 'inbox-1')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(ctrl.conversations({ user: admin }, 'otra-cuenta', 'inbox-1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('no deja leer bandejas de otro tenant', async () => {
    const { ctrl } = setup([]);
    await expect(ctrl.conversations({ user: admin }, 'acme', 'inbox-de-otro')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('pagina con cursor estable y avisa cuando no hay más', async () => {
    const at = new Date('2026-01-01T00:00:00Z');
    const rows = [1, 2, 3].map((n) => ({ id: `c${n}`, createdAt: at, updatedAt: at, inboxId: 'inbox-1', recordId: null, contactId: '57300', labelIds: [] }));
    const { ctrl } = setup(rows as never);
    const p1 = await ctrl.conversations({ user: admin }, 'acme', 'inbox-1', undefined, '2');
    expect(p1.data.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(p1.nextCursor).toBeTruthy();
    const [iso, id] = Buffer.from(p1.nextCursor!, 'base64url').toString().split('|');
    expect(id).toBe('c2');
    expect(iso).toBe(at.toISOString());
    const last = await ctrl.conversations({ user: admin }, 'acme', 'inbox-1', undefined, '5');
    expect(last.nextCursor).toBeNull();
  });

  it('incluye los no leídos de cada conversación', async () => {
    const at = new Date('2026-01-01T00:00:00Z');
    const rows = [
      { id: 'c1', createdAt: at, updatedAt: at, inboxId: 'inbox-1', recordId: null, contactId: '57300', labelIds: [], unreadCount: 4 },
      { id: 'c2', createdAt: at, updatedAt: at, inboxId: 'inbox-1', recordId: null, contactId: '57301', labelIds: [] },
    ];
    const { ctrl } = setup(rows as never);
    const page = await ctrl.conversations({ user: admin }, 'acme', 'inbox-1', undefined, '5');
    expect(page.data.map((c) => c.unreadCount)).toEqual([4, 0]);
  });
});
