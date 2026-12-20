export class ApiError extends Error {
  constructor(statusCode, code, message, details = null) {
    super(message);
    this.details = details;
    this.name = "ApiError";
    this.statusCode = statusCode;
    this.code = code;
  }
}
