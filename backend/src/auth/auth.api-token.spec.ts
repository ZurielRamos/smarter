import { AuthService } from './auth.service';

describe('AuthService.authenticateApiToken', () => {
  const make = (found: unknown) => {
    const userRepo = { findOne: jest.fn().mockResolvedValue(found) };
    const svc = Object.create(AuthService.prototype) as AuthService;
    Object.assign(svc, { userRepo });
    const validate = jest.spyOn(svc, 'validateToken').mockResolvedValue({ id: 'u1' } as never);
    return { svc, userRepo, validate };
  };

  it('acepta un token de 64 hex de un usuario activo', async () => {
    const { svc, userRepo, validate } = make({ id: 'u1' });
    await expect(svc.authenticateApiToken('a'.repeat(64))).resolves.toEqual({ id: 'u1' });
    expect(userRepo.findOne).toHaveBeenCalledWith(expect.objectContaining({ where: { apiToken: 'a'.repeat(64), isActive: true } }));
    expect(validate).toHaveBeenCalledWith({ sub: 'u1' });
  });

  it('rechaza formatos que no son token de API sin consultar la base', async () => {
    const { svc, userRepo } = make({ id: 'u1' });
    for (const t of ['', 'corto', 'a.b.c', 'z'.repeat(64), 'a'.repeat(65)]) await expect(svc.authenticateApiToken(t)).resolves.toBeNull();
    expect(userRepo.findOne).not.toHaveBeenCalled();
  });

  it('token desconocido o usuario inactivo: null', async () => {
    const { svc } = make(null);
    await expect(svc.authenticateApiToken('b'.repeat(64))).resolves.toBeNull();
  });
});
