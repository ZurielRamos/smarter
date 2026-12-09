import { Global, Module } from '@nestjs/common';
import { GoogleSheetsService } from './google-sheets.service';

/** Lectura directa de Google Sheets (cuenta de servicio). Global: lo usan reclutamiento y la calidad. */
@Global()
@Module({
  providers: [GoogleSheetsService],
  exports: [GoogleSheetsService],
})
export class GoogleSheetsModule {}
