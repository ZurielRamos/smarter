import { BadRequestException, Body, Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { TenantAccessGuard } from '../../auth/tenant-access.guard';
import { ModuleFeatureGuard } from '../../auth/module-feature.guard';
import { RequiresFeature } from '../../auth/requires-feature.decorator';
import { isAdminRole } from '../../users/enums/tenant-role.enum';
import { ScoringService } from './scoring.service';

const admin = (tenantId: string, req: any) => {
  const u = req.user;
  if (u?.isSuperAdmin) return;
  const m = u?.tenantRoles?.find((tr: any) => tr.tenantId === tenantId);
  if (!m || !isAdminRole(m.role)) throw new ForbiddenException('Solo owner o admin');
};

/** Score de los encuestadores del proyecto (cuenta reclutadora). */
@Controller('reclutamiento/:tenantId/scores')
@UseGuards(JwtAuthGuard, TenantAccessGuard, ModuleFeatureGuard)
@RequiresFeature('reclutamiento')
export class ScoringController {
  constructor(private readonly scoring: ScoringService) {}

  @Get()
  ranking(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.scoring.ranking(tenantId);
  }

  @Get('by-contact/:recordId')
  contact(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('recordId', ParseUUIDPipe) recordId: string) {
    return this.scoring.contact(tenantId, recordId);
  }

  /** Pesos de las dimensiones (suman 100). Recalcula. */
  @Put('weights')
  weights(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: { weights?: unknown }, @Req() req: any) {
    admin(tenantId, req);
    return this.scoring.setWeights(tenantId, body?.weights);
  }

  /** Recalcula ahora. */
  @Post('recompute')
  async recompute(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    await this.scoring.recomputeTenant(tenantId);
    return this.scoring.ranking(tenantId);
  }
}

/** Score de la red de una persona de la base central (cuenta organización). */
@Controller('contact-network/:tenantId/people/:recordId/score')
@UseGuards(JwtAuthGuard, TenantAccessGuard)
export class NetworkScoreController {
  constructor(
    private readonly scoring: ScoringService,
    @InjectDataSource() private readonly ds: DataSource,
  ) {}

  @Get()
  async get(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Param('recordId', ParseUUIDPipe) recordId: string, @Req() req: any) {
    admin(tenantId, req);
    const [t] = await this.ds.query(`SELECT is_organization FROM tenants WHERE id = $1`, [tenantId]);
    if (!t?.is_organization) throw new BadRequestException('Esta cuenta no es una organización');
    return this.scoring.network(tenantId, recordId);
  }
}
