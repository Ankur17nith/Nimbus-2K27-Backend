import { HttpError } from "../utils/httpError.js";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "../utils/password.js";

const MAX_ID_TOKEN_LENGTH = 8192;
const MAX_REFRESH_TOKEN_LENGTH = 512;
const MAX_EMAIL_LENGTH = 254;
const MAX_NAME_LENGTH = 100;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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

  let loginAs = "student";
  if (body && typeof body === "object" && body.loginAs !== undefined && body.loginAs !== null && body.loginAs !== "") {
    if (typeof body.loginAs !== "string") {
      throw new HttpError(400, "Invalid request: 'loginAs' must be 'student' or 'admin'");
    }
    const normalized = body.loginAs.trim().toLowerCase();
    if (normalized !== "student" && normalized !== "admin") {
      throw new HttpError(400, "Invalid request: 'loginAs' must be 'student' or 'admin'");
    }
    loginAs = normalized;
  }

  return { idToken: trimmed, loginAs };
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

function readEmail(body) {
  const raw = body && typeof body === "object" ? body.email : undefined;
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new HttpError(400, "Invalid request: 'email' is required");
  }
  const email = raw.trim().toLowerCase();
  if (email.length > MAX_EMAIL_LENGTH || !EMAIL_REGEX.test(email)) {
    throw new HttpError(400, "Invalid request: 'email' must be a valid email address");
  }
  return email;
}

function readLoginAs(body) {
  const v = body.loginAs;
  if (v === undefined || v === null || v === "") return "student";
  const normalized = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (normalized !== "student" && normalized !== "admin") {
    throw new HttpError(400, "Invalid request: 'loginAs' must be 'student' or 'admin'");
  }
  return normalized;
}

/**
 * Validates POST /api/v1/auth/register. Email is trimmed and lower-cased.
 * @param {unknown} body
 * @returns {{ email: string, password: string, name: string }}
 */
export function validateRegisterBody(body) {
  const email = readEmail(body);

  const password = body.password;
  if (
    typeof password !== "string" ||
    password.length < MIN_PASSWORD_LENGTH ||
    password.length > MAX_PASSWORD_LENGTH
  ) {
    throw new HttpError(
      400,
      `Invalid request: 'password' must be ${MIN_PASSWORD_LENGTH}-${MAX_PASSWORD_LENGTH} characters`
    );
  }
  if (password.trim() === "") {
    throw new HttpError(400, "Invalid request: 'password' cannot be only spaces");
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name === "" || name.length > MAX_NAME_LENGTH) {
    throw new HttpError(
      400,
      `Invalid request: 'name' is required (at most ${MAX_NAME_LENGTH} characters)`
    );
  }

  return { email, password, name };
}

/**
 * Validates POST /api/v1/auth/login. No strength rules here, only size limits.
 * @param {unknown} body
 * @returns {{ email: string, password: string, loginAs: "student" | "admin" }}
 */
export function validateEmailLoginBody(body) {
  const email = readEmail(body);
  const password = body.password;
  if (
    typeof password !== "string" ||
    password === "" ||
    password.length > MAX_PASSWORD_LENGTH
  ) {
    throw new HttpError(400, "Invalid request: 'password' is required");
  }
  return { email, password, loginAs: readLoginAs(body) };
}
