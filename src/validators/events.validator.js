import { HttpError } from "../utils/httpError.js";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ALLOWED_DISPLAY_STATUS_FILTERS = Object.freeze([
  "all",
  "upcoming",
  "active",
  "completed",
  "cancelled",
]);

export const DEFAULT_EVENTS_LIMIT = 20;
export const MAX_EVENTS_LIMIT = 50;
const MAX_SEARCH_LENGTH = 100;
const MAX_TYPE_LENGTH = 60;

/**
 * Checks whether a string is a valid UUID.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidUuid(value) {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

/**
 * Validates an event UUID route parameter.
 * @param {unknown} id
 * @returns {string}
 */
export function validateEventIdParam(id) {
  if (!isValidUuid(id)) {
    throw new HttpError(400, "Invalid event id: expected a valid UUID");
  }
  return id.trim().toLowerCase();
}

/**
 * Encodes a stable (startTime, id) pagination cursor as base64url.
 * @param {{ startTime: Date, id: string }} item
 * @returns {string}
 */
export function encodeCursor(item) {
  const payload = {
    s: item.startTime.toISOString(),
    i: item.id,
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

/**
 * Decodes and validates a base64url pagination cursor.
 * @param {unknown} cursor
 * @returns {{ startTime: Date, id: string }}
 */
export function decodeCursor(cursor) {
  if (typeof cursor !== "string" || cursor.trim().length === 0) {
    throw new HttpError(400, "Invalid pagination cursor");
  }

  try {
    const raw = Buffer.from(cursor.trim(), "base64url").toString("utf8");
    const parsed = JSON.parse(raw);

    if (
      !parsed ||
      typeof parsed.s !== "string" ||
      !isValidUuid(parsed.i)
    ) {
      throw new Error("Malformed cursor payload");
    }

    const startTime = new Date(parsed.s);
    if (Number.isNaN(startTime.getTime())) {
      throw new Error("Invalid cursor timestamp");
    }

    return {
      startTime,
      id: parsed.i.toLowerCase(),
    };
  } catch {
    throw new HttpError(400, "Invalid pagination cursor");
  }
}

/**
 * Parses an optional boolean query parameter ("true" / "false").
 * @param {unknown} value
 * @param {string} fieldName
 * @returns {boolean | undefined}
 */
function parseOptionalBoolean(value, fieldName) {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new HttpError(400, `Invalid ${fieldName}: expected true or false`);
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  throw new HttpError(400, `Invalid ${fieldName}: expected true or false`);
}

/**
 * Parses an optional ISO-8601 date-time query parameter.
 * @param {unknown} value
 * @param {string} fieldName
 * @returns {Date | undefined}
 */
function parseOptionalIsoDate(value, fieldName) {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string") {
    throw new HttpError(400, `Invalid ${fieldName}: expected an ISO-8601 timestamp`);
  }
  const parsed = new Date(value.trim());
  if (Number.isNaN(parsed.getTime())) {
    throw new HttpError(400, `Invalid ${fieldName}: expected an ISO-8601 timestamp`);
  }
  return parsed;
}

/**
 * Parses and validates query parameters for GET /api/v1/events.
 * @param {Record<string, unknown>} query
 */
export function validateListEventsQuery(query = {}) {
  const rawStatus =
    typeof query.status === "string" && query.status.trim() !== ""
      ? query.status.trim().toLowerCase()
      : "all";

  if (!ALLOWED_DISPLAY_STATUS_FILTERS.includes(rawStatus)) {
    throw new HttpError(
      400,
      `Invalid status filter. Allowed values: ${ALLOWED_DISPLAY_STATUS_FILTERS.join(", ")}`
    );
  }

  const includeCancelledParam = parseOptionalBoolean(
    query.includeCancelled,
    "includeCancelled"
  );
  if (rawStatus === "cancelled" && includeCancelledParam === false) {
    throw new HttpError(
      400,
      "Cannot combine status=cancelled with includeCancelled=false"
    );
  }
  const includeCancelled = includeCancelledParam ?? true;

  let clubId;
  if (query.clubId !== undefined && query.clubId !== "") {
    if (!isValidUuid(query.clubId)) {
      throw new HttpError(400, "Invalid clubId: expected a valid UUID");
    }
    clubId = query.clubId.trim().toLowerCase();
  }

  let type;
  if (typeof query.type === "string" && query.type.trim() !== "") {
    const trimmedType = query.type.trim();
    if (trimmedType.length > MAX_TYPE_LENGTH) {
      throw new HttpError(
        400,
        `Invalid type: must be at most ${MAX_TYPE_LENGTH} characters`
      );
    }
    type = trimmedType;
  }

  const rawSearch = query.search ?? query.q;
  let search;
  if (typeof rawSearch === "string" && rawSearch.trim() !== "") {
    const trimmedSearch = rawSearch.trim();
    if (trimmedSearch.length > MAX_SEARCH_LENGTH) {
      throw new HttpError(
        400,
        `Invalid search: must be at most ${MAX_SEARCH_LENGTH} characters`
      );
    }
    search = trimmedSearch;
  }

  const from = parseOptionalIsoDate(query.from, "from");
  const to = parseOptionalIsoDate(query.to, "to");
  if (from && to && from > to) {
    throw new HttpError(400, "'from' must be earlier than or equal to 'to'");
  }

  const rawSort =
    typeof query.sort === "string" && query.sort.trim() !== ""
      ? query.sort.trim().toLowerCase()
      : "asc";
  if (rawSort !== "asc" && rawSort !== "desc") {
    throw new HttpError(400, "Invalid sort: allowed values are asc, desc");
  }

  let limit = DEFAULT_EVENTS_LIMIT;
  if (query.limit !== undefined && query.limit !== "") {
    const parsedLimit = Number(query.limit);
    if (
      !Number.isInteger(parsedLimit) ||
      parsedLimit < 1 ||
      parsedLimit > MAX_EVENTS_LIMIT
    ) {
      throw new HttpError(
        400,
        `Invalid limit: expected an integer between 1 and ${MAX_EVENTS_LIMIT}`
      );
    }
    limit = parsedLimit;
  }

  const cursor =
    query.cursor !== undefined && query.cursor !== ""
      ? decodeCursor(query.cursor)
      : undefined;

  return {
    status: rawStatus,
    includeCancelled,
    clubId,
    type,
    search,
    from,
    to,
    sort: rawSort,
    limit,
    cursor,
  };
}
