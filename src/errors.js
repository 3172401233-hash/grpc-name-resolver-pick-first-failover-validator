export class GrpcError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "GrpcError";
    this.code = code;
    this.details = details;
  }
}

export const StatusCode = Object.freeze({
  OK: "OK",
  UNAVAILABLE: "UNAVAILABLE",
  DEADLINE_EXCEEDED: "DEADLINE_EXCEEDED",
  INVALID_ARGUMENT: "INVALID_ARGUMENT",
});
