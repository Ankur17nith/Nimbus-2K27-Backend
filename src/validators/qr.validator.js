import { HttpError } from "../utils/httpError.js";
import { isValidUuid } from "./events.validator.js";

const MAX_PAYLOAD_LENGTH = 200;

/**
 * Validates a UUID route parameter.
 * @param {unknown} value
 * @param {string} name  parameter name used in the error message
 * @returns {string} lower-cased UUID
 */
export function validateUuidParam(value, name) {
  if (!isValidUuid(value)) {
    throw new HttpError(400, `Invalid ${name}: expected a valid UUID`);
  }
  return value.trim().toLowerCase();
}

/**
 * Validates the body of POST /attendance/scan.
 * Only the payload is accepted from the client. Any userId in the body is
 * ignored on purpose: the student comes from the authenticated session.
 * @param {unknown} body
 * @returns {{ payload: string }}
 */
export function validateScanBody(body) {
  const payload = body && typeof body === "object" ? body.payload : undefined;

  if (typeof payload !== "string" || payload.trim() === "") {
    throw new HttpError(400, "Invalid request: 'payload' is required");
  }

  const trimmed = payload.trim();
  if (trimmed.length > MAX_PAYLOAD_LENGTH) {
    throw new HttpError(
      400,
      `Invalid request: 'payload' must be at most ${MAX_PAYLOAD_LENGTH} characters`
    );
  }

  return { payload: trimmed };
}
