import { HttpError } from "../utils/httpError.js";
import { isValidUuid } from "./events.validator.js";

const MAX_POINTS_AMOUNT = 10_000;
const MAX_NOTE_LENGTH = 500;
const MAX_IDEMPOTENCY_KEY_LENGTH = 128;
const DEFAULT_HISTORY_LIMIT = 20;
const MAX_HISTORY_LIMIT = 100;

/**
 * Validates POST /api/v1/points/awards request body.
 * @param {unknown} body
 */
export function validateManualAwardBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "Request body must be a JSON object");
  }

  const rawType =
    typeof body.recipientType === "string"
      ? body.recipientType.trim().toLowerCase()
      : "";
  if (rawType !== "user" && rawType !== "club") {
    throw new HttpError(
      400,
      "Invalid request: 'recipientType' must be 'user' or 'club'"
    );
  }

  if (!isValidUuid(body.recipientId)) {
    throw new HttpError(
      400,
      "Invalid request: 'recipientId' must be a valid UUID"
    );
  }
  const recipientId = body.recipientId.trim().toLowerCase();

  const rawReason =
    typeof body.reason === "string" && body.reason.trim() !== ""
      ? body.reason.trim().toUpperCase()
      : "MANUAL_AWARD";
  if (rawReason !== "MANUAL_AWARD" && rawReason !== "CORRECTION") {
    throw new HttpError(
      400,
      "Invalid request: 'reason' must be 'MANUAL_AWARD' or 'CORRECTION'"
    );
  }

  if (
    typeof body.amount !== "number" ||
    !Number.isInteger(body.amount) ||
    body.amount === 0 ||
    Math.abs(body.amount) > MAX_POINTS_AMOUNT
  ) {
    throw new HttpError(
      400,
      `Invalid request: 'amount' must be a non-zero integer within [-${MAX_POINTS_AMOUNT}, ${MAX_POINTS_AMOUNT}]`
    );
  }

  if (rawReason === "MANUAL_AWARD" && body.amount < 0) {
    throw new HttpError(
      400,
      "Invalid request: 'amount' must be positive for MANUAL_AWARD (use CORRECTION for deductions)"
    );
  }

  if (typeof body.note !== "string" || body.note.trim() === "") {
    throw new HttpError(
      400,
      "Invalid request: 'note' is required for auditability"
    );
  }
  const note = body.note.trim();
  if (note.length > MAX_NOTE_LENGTH) {
    throw new HttpError(
      400,
      `Invalid request: 'note' must be at most ${MAX_NOTE_LENGTH} characters`
    );
  }

  let eventId = null;
  if (body.eventId !== undefined && body.eventId !== null && body.eventId !== "") {
    if (!isValidUuid(body.eventId)) {
      throw new HttpError(
        400,
        "Invalid request: 'eventId' must be a valid UUID"
      );
    }
    eventId = body.eventId.trim().toLowerCase();
  }

  let idempotencyKey = null;
  if (
    body.idempotencyKey !== undefined &&
    body.idempotencyKey !== null &&
    body.idempotencyKey !== ""
  ) {
    if (typeof body.idempotencyKey !== "string" || body.idempotencyKey.trim() === "") {
      throw new HttpError(
        400,
        "Invalid request: 'idempotencyKey' must be a non-empty string"
      );
    }
    const trimmedKey = body.idempotencyKey.trim();
    if (trimmedKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      throw new HttpError(
        400,
        `Invalid request: 'idempotencyKey' must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`
      );
    }
    idempotencyKey = trimmedKey;
  }

  return {
    recipientType: rawType,
    recipientId,
    amount: body.amount,
    reason: rawReason,
    note,
    eventId,
    idempotencyKey,
  };
}

/**
 * Validates POST /api/v1/points/:entryId/reverse request body.
 * @param {unknown} body
 */
export function validateReversePointsBody(body = {}) {
  if (body === undefined || body === null) return { note: null };
  if (typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "Request body must be a JSON object");
  }
  if (body.note === undefined || body.note === null || body.note === "") {
    return { note: null };
  }
  if (typeof body.note !== "string") {
    throw new HttpError(400, "Invalid request: 'note' must be a string");
  }
  const trimmed = body.note.trim();
  if (trimmed.length > MAX_NOTE_LENGTH) {
    throw new HttpError(
      400,
      `Invalid request: 'note' must be at most ${MAX_NOTE_LENGTH} characters`
    );
  }
  return { note: trimmed || null };
}

/**
 * Validates pagination query for points history endpoints.
 * @param {Record<string, unknown>} [query]
 */
export function validatePointsHistoryQuery(query = {}) {
  let limit = DEFAULT_HISTORY_LIMIT;
  if (query.limit !== undefined && query.limit !== "") {
    const parsed = Number(query.limit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_HISTORY_LIMIT) {
      throw new HttpError(
        400,
        `Invalid limit: expected an integer between 1 and ${MAX_HISTORY_LIMIT}`
      );
    }
    limit = parsed;
  }

  let offset = 0;
  if (query.offset !== undefined && query.offset !== "") {
    const parsed = Number(query.offset);
    if (!Number.isInteger(parsed) || parsed < 0) {
      throw new HttpError(400, "Invalid offset: expected a non-negative integer");
    }
    offset = parsed;
  }

  return { limit, offset };
}
