/**
 * `DataSource.query` devuelve `[filas, cantidad]` para UPDATE/DELETE ... RETURNING y solo
 * las filas para un SELECT. Esta función entrega siempre las filas.
 */
export function returnedRows<T = any>(result: unknown): T[] {
  if (Array.isArray(result) && result.length === 2 && Array.isArray(result[0]) && typeof result[1] === 'number') return result[0] as T[];
  return result as T[];
}
