export class ApiError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export const badRequest = (message, code) => new ApiError(400, message, code);
export const notFound = (what = 'Item') => new ApiError(404, `${what} not found.`);
