import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Tenant } from '../tenants/tenant.entity';
import { CursosModule } from '../cursos/cursos.module';
import { OrgPortalService } from './org-portal.service';
import { OrgPortalConfigController, OrgPortalController } from './org-portal.controller';

/** Portal de la organización para sus encuestadores (ver OrgPortalService). */
@Module({
  imports: [
    TypeOrmModule.forFeature([Tenant]),
    CursosModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({ secret: config.get<string>('JWT_SECRET', 'stratecast-super-secret-key') }),
    }),
  ],
  controllers: [OrgPortalController, OrgPortalConfigController],
  providers: [OrgPortalService],
})
export class OrgPortalModule {}
