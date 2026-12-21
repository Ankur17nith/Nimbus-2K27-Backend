/**
 * PLACEHOLDER AUTH MIDDLEWARE — TO BE REPLACED BY MEMBER 3 (Google OAuth & Sessions)
 *
 * Contract for all downstream modules:
 *   req.user = { id: string (UUID), role: "STUDENT" | "ORGANIZER" | "ADMIN" }
 *
 * Development / test usage only:
 *   Pass header `x-dev-user-id: <user-uuid>` (and optionally `x-dev-user-role`).
 *   This placeholder is HARD-DISABLED when NODE_ENV === "production".
 */

const UUID_REGEX =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const VALID_ROLES = new Set(["STUDENT", "ORGANIZER", "ADMIN"]);

export function requireAuth(req, res, next) {
    if (process.env.NODE_ENV === "production") {
        return res.status(401).json({
            success: false,
            message: "Authentication required",
        });
    }

    const rawUserId = req.get("x-dev-user-id")?.trim();

    if (!rawUserId) {
        return res.status(401).json({
            success: false,
            message: "Authentication required",
        });
    }

    if (!UUID_REGEX.test(rawUserId)) {
        return res.status(401).json({
            success: false,
            message: "Invalid authentication credentials",
        });
    }

    const rawRole = req.get("x-dev-user-role")?.trim().toUpperCase();
    const role = rawRole && VALID_ROLES.has(rawRole) ? rawRole : "STUDENT";

    req.user = {
        id: rawUserId,
        role,
    };

    return next();
}

/**
 * Optional dev auth middleware for public-or-personalized endpoints (e.g., GET /events).
 * Populates req.user when a valid x-dev-user-id is provided in non-production,
 * otherwise proceeds unauthenticated without error.
 */
export function optionalAuth(req, res, next) {
    if (process.env.NODE_ENV === "production") {
        return next();
    }

    const rawUserId = req.get("x-dev-user-id")?.trim();
    if (!rawUserId || !UUID_REGEX.test(rawUserId)) {
        return next();
    }

    const rawRole = req.get("x-dev-user-role")?.trim().toUpperCase();
    const role = rawRole && VALID_ROLES.has(rawRole) ? rawRole : "STUDENT";

    req.user = {
        id: rawUserId,
        role,
    };

    return next();
}

export default requireAuth;
