import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ApiTokenGuard } from '../auth/api-token.guard';
import { GeoService, type GeoPoint } from './geo.service';

/**
 * Ubicaciones contra las manzanas del DANE. Para cualquier usuario con sesión, de cualquier cuenta: la capa es
 * pública (DANE) y general, no pertenece a ninguna cuenta.
 */
@Controller('geo')
@UseGuards(JwtAuthGuard)
export class GeoController {
  constructor(private readonly geo: GeoService) {}

  /** Un punto: /geo/manzana?lat=6.2518&lng=-75.5636&accuracy=20 */
  @Get('manzana')
  async one(@Query('lat') lat: string, @Query('lng') lng: string, @Query('accuracy') accuracy?: string, @Query('radius') radius?: string) {
    const [r] = await this.geo.lookup([{ lat: Number(lat), lng: Number(lng), accuracy: accuracy === undefined ? null : Number(accuracy) }], { radiusM: radius ? Number(radius) : undefined });
    return r;
  }

  /** Varios puntos (hasta 500): { points: [{ lat, lng, accuracy? }], radiusM?, maxAccuracyM? } */
  @Post('manzanas')
  many(@Body() body: { points?: GeoPoint[]; radiusM?: number; maxAccuracyM?: number }) {
    return this.geo.lookup(body?.points ?? [], { radiusM: body?.radiusM, maxAccuracyM: body?.maxAccuracyM });
  }
}

/**
 * La misma consulta para sistemas externos (Survey, scripts, otras apps): token de API de cualquier usuario
 * en el header `x-api-token`.
 *   GET  /api/v1/geo/manzana?lat=4.6486&lng=-74.0636&accuracy=20
 *   POST /api/v1/geo/manzanas  { points: [{ lat, lng, accuracy? }] }
 */
@Controller('v1/geo')
@UseGuards(ApiTokenGuard)
export class ApiGeoController {
  constructor(private readonly geo: GeoService) {}

  @Get('manzana')
  async one(@Query('lat') lat: string, @Query('lng') lng: string, @Query('accuracy') accuracy?: string, @Query('radius') radius?: string) {
    const [r] = await this.geo.lookup([{ lat: Number(lat), lng: Number(lng), accuracy: accuracy === undefined ? null : Number(accuracy) }], { radiusM: radius ? Number(radius) : undefined });
    return r;
  }

  @Post('manzanas')
  many(@Body() body: { points?: GeoPoint[]; radiusM?: number; maxAccuracyM?: number }) {
    return this.geo.lookup(body?.points ?? [], { radiusM: body?.radiusM, maxAccuracyM: body?.maxAccuracyM });
  }
}
