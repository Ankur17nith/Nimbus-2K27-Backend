import { HttpError } from "../utils/httpError.js";

const VALID_ROLES = new Set(["STUDENT", "ORGANIZER", "ADMIN"]);

/**
 * Validates PATCH /api/v1/admin/users/:userId/role body.
 * @param {unknown} body
 * @returns {{ role: "STUDENT" | "ORGANIZER" | "ADMIN" }}
 */
export function validateUpdateUserRoleBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "Request body must be a JSON object");
  }
  if (typeof body.role !== "string") {
    throw new HttpError(
      400,
      "Invalid request: 'role' must be 'STUDENT', 'ORGANIZER', or 'ADMIN'"
    );
  }
  const role = body.role.trim().toUpperCase();
  if (!VALID_ROLES.has(role)) {
    throw new HttpError(
      400,
      "Invalid request: 'role' must be 'STUDENT', 'ORGANIZER', or 'ADMIN'"
    );
  }
  return { role };
}

/**
 * Validates PATCH /api/v1/admin/users/:userId/status body.
 * @param {unknown} body
 * @returns {{ isActive: boolean }}
 */
export function validateUpdateUserStatusBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "Request body must be a JSON object");
  }
  if (typeof body.isActive !== "boolean") {
    throw new HttpError(400, "Invalid request: 'isActive' must be a boolean");
  }
  return { isActive: body.isActive };
}
