import { ChatsGateway } from './chats.gateway';

/** Conexión al socket: con JWT (web/app) o con el token de API de una integración (Research Platform). */
describe('ChatsGateway.handleConnection', () => {
  const TENANT = 't1';
  const user = { id: 'u1', isSuperAdmin: false, tenantRoles: [{ tenantId: TENANT }] };
  let auth: { authenticateToken: jest.Mock; authenticateApiToken: jest.Mock };
  let gateway: ChatsGateway;

  const socket = (token?: string, tenantId: string | undefined = TENANT) => ({
    id: 's1',
    handshake: { auth: token ? { token } : {}, headers: {}, query: { tenantId } },
    data: {} as Record<string, unknown>,
    join: jest.fn(),
    emit: jest.fn(),
    disconnect: jest.fn(),
  });

  beforeEach(() => {
    auth = { authenticateToken: jest.fn(), authenticateApiToken: jest.fn() };
    gateway = new ChatsGateway(auth as never, {} as never, { get: () => undefined } as never);
  });

  it('un JWT se valida como sesión y entra a la sala del tenant', async () => {
    auth.authenticateToken.mockResolvedValue(user);
    const s = socket('a.b.c');
    await gateway.handleConnection(s as never);
    expect(auth.authenticateToken).toHaveBeenCalledWith('a.b.c');
    expect(auth.authenticateApiToken).not.toHaveBeenCalled();
    expect(s.join).toHaveBeenCalledWith(`tenant:${TENANT}`);
  });

  it('un token sin puntos se valida como token de API y entra a la sala', async () => {
    auth.authenticateApiToken.mockResolvedValue(user);
    const token = 'f'.repeat(64);
    const s = socket(token);
    await gateway.handleConnection(s as never);
    expect(auth.authenticateApiToken).toHaveBeenCalledWith(token);
    expect(auth.authenticateToken).not.toHaveBeenCalled();
    expect(s.join).toHaveBeenCalledWith(`tenant:${TENANT}`);
    expect(s.disconnect).not.toHaveBeenCalled();
  });

  it('token de API inválido, sin token o de otro tenant: se desconecta', async () => {
    auth.authenticateApiToken.mockResolvedValue(null);
    const bad = socket('0'.repeat(64));
    await gateway.handleConnection(bad as never);
    expect(bad.disconnect).toHaveBeenCalledWith(true);
    expect(bad.join).not.toHaveBeenCalled();

    const none = socket(undefined);
    await gateway.handleConnection(none as never);
    expect(none.disconnect).toHaveBeenCalledWith(true);

    auth.authenticateApiToken.mockResolvedValue(user);
    const other = socket('f'.repeat(64), 'otro-tenant');
    await gateway.handleConnection(other as never);
    expect(other.disconnect).toHaveBeenCalledWith(true);
    expect(other.join).not.toHaveBeenCalled();
  });
});
