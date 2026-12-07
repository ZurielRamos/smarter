import { BadRequestException, CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { isAdminRole } from '../users/enums/tenant-role.enum';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Solo owner/admin de la cuenta (o super admin) pueden ver y operar la sincronización con Survey. Va después de JwtAuthGuard. */
@Injectable()
export class SurveySyncAccessGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const tenantId = request.params?.tenantId;
    if (!tenantId || !UUID_RE.test(tenantId)) throw new BadRequestException('tenantId inválido');
    const user = request.user;
    if (user?.isSuperAdmin) return true;
    const membership = user?.tenantRoles?.find((tr: any) => tr.tenantId === tenantId);
    if (!membership) throw new ForbiddenException('No tienes acceso a esta cuenta');
    if (!isAdminRole(membership.role)) throw new ForbiddenException('Solo owner o admin pueden administrar la sincronización con Survey');
    return true;
  }
}
