import { createHmac, timingSafeEqual } from 'crypto';

/** Ventana de validez de una petición firmada. Debe coincidir con el controlador de Survey. */
export const SIGNATURE_WINDOW_SECONDS = 300;

/**
 * Firma de una petición a Survey: HMAC-SHA256 en hexadecimal de `"<timestamp>.<cuerpo>"`.
 * El timestamp (segundos Unix) va en `X-Sync-Timestamp` y la firma en `X-Sync-Signature`.
 * Todas las peticiones son POST con cuerpo JSON, así que la firma no depende de la URL
 * (que puede variar según dónde esté instalado Survey).
 */
export function signBody(secret: string, timestamp: number, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

export function verifySignature(secret: string, timestamp: number, body: string, signature: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  if (!Number.isFinite(timestamp) || Math.abs(nowSeconds - timestamp) > SIGNATURE_WINDOW_SECONDS) return false;
  const expected = Buffer.from(signBody(secret, timestamp, body));
  const given = Buffer.from(String(signature));
  return expected.length === given.length && timingSafeEqual(expected, given);
}
