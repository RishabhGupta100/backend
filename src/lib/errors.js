export class ApiError extends Error {
  constructor(status, message, code, extra = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    if (extra) this.extra = extra;
  }
}
export const badRequest = (message, code, extra) => new ApiError(400, message, code, extra);
export const notFound = (what = 'Item') => new ApiError(404, `${what} not found.`);
