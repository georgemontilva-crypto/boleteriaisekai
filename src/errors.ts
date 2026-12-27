/** Error esperado: su mensaje se muestra a la persona. Cualquier otro error responde un 500 genérico. */
export class AppError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly extra?: Record<string, unknown>) { super(message); }
}
export const bad = (code: string, m: string, extra?: Record<string, unknown>) => new AppError(400, code, m, extra);
export const unauthorized = (m = 'Inicia sesión para continuar') => new AppError(401, 'unauthorized', m);
export const forbidden = (m = 'No tienes permiso para hacer esto', code = 'forbidden') => new AppError(403, code, m);
export const notFound = (m = 'No encontramos lo que buscas') => new AppError(404, 'not_found', m);
export const conflict = (code: string, m: string, extra?: Record<string, unknown>) => new AppError(409, code, m, extra);
export const tooMany = (m = 'Demasiados intentos. Espera unos minutos.') => new AppError(429, 'too_many_requests', m);
