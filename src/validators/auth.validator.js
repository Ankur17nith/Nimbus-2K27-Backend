import { HttpError } from "../utils/httpError.js";

const MAX_ID_TOKEN_LENGTH = 8192;
const MAX_REFRESH_TOKEN_LENGTH = 512;

/**
 * Validates POST /api/v1/auth/google request body.
 * @param {unknown} body
 * @returns {{ idToken: string }}
 */
export function validateGoogleLoginBody(body) {
  const idToken =
    body && typeof body === "object" ? body.idToken : undefined;

  if (typeof idToken !== "string" || idToken.trim() === "") {
    throw new HttpError(400, "Invalid request: 'idToken' is required");
  }

  const trimmed = idToken.trim();
  if (trimmed.length > MAX_ID_TOKEN_LENGTH) {
    throw new HttpError(
      400,
      `Invalid request: 'idToken' must be at most ${MAX_ID_TOKEN_LENGTH} characters`
    );
  }

  return { idToken: trimmed };
}

/**
 * Validates POST /api/v1/auth/refresh and POST /api/v1/auth/logout request body.
 * @param {unknown} body
 * @returns {{ refreshToken: string }}
 */
export function validateRefreshTokenBody(body) {
  const refreshToken =
    body && typeof body === "object" ? body.refreshToken : undefined;

  if (typeof refreshToken !== "string" || refreshToken.trim() === "") {
    throw new HttpError(400, "Invalid request: 'refreshToken' is required");
  }

  const trimmed = refreshToken.trim();
  if (trimmed.length > MAX_REFRESH_TOKEN_LENGTH) {
    throw new HttpError(
      400,
      `Invalid request: 'refreshToken' must be at most ${MAX_REFRESH_TOKEN_LENGTH} characters`
    );
  }

  return { refreshToken: trimmed };
}
