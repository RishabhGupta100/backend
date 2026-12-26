export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status }
}
export const need = (ok, status, message) => { if (!ok) throw new HttpError(status, message) }
