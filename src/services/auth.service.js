import { getAuthConfig } from "../config/auth.config.js";
import { HttpError } from "../utils/httpError.js";
import {
  generateRefreshToken,
  hashRefreshToken,
  signAccessToken,
  verifyGoogleIdToken,
} from "../utils/jwt.js";
import { burnPasswordCheck, hashPassword, verifyPassword } from "../utils/password.js";

async function defaultGetDb() {
  const mod = await import("../lib/prisma.js");
  return mod.prisma;
}

/**
 * HttpError carrying a machine-readable auth error code for Flutter.
 */
export class AuthError extends HttpError {
  /**
   * @param {number} statusCode
   * @param {string} code
   * @param {string} message
   */
  constructor(statusCode, code, message) {
    super(statusCode, message);
    this.name = "AuthError";
    this.code = code;
  }
}

const GOOGLE_FAILURE_MAP = Object.freeze({
  EXPIRED: [401, "GOOGLE_TOKEN_EXPIRED", "Google ID token has expired"],
  INVALID_ISSUER: [401, "INVALID_GOOGLE_ISSUER", "Invalid Google token issuer"],
  INVALID_AUDIENCE: [
    401,
    "INVALID_GOOGLE_AUDIENCE",
    "Google token was not issued for this app",
  ],
  EMAIL_NOT_VERIFIED: [
    403,
    "EMAIL_NOT_VERIFIED",
    "Google account email must be verified",
  ],
  DISALLOWED_DOMAIN: [
    403,
    "DISALLOWED_EMAIL_DOMAIN",
    "This email domain is not allowed to sign in",
  ],
});

function formatAuthUser(user) {
  const roleUpper = String(user.role ?? "STUDENT").toUpperCase();
  return {
    id: user.id,
    email: user.email,
    emailVerified: Boolean(user.emailVerified),
    name: user.name,
    pictureUrl: user.pictureUrl ?? null,
    role: user.role,
    redirectTo: roleUpper === "ADMIN" ? "admin_dashboard" : "student_home",
    lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
  };
}

const USER_AUTH_SELECT = {
  id: true,
  googleSub: true,
  email: true,
  emailVerified: true,
  name: true,
  pictureUrl: true,
  role: true,
  isActive: true,
  deletedAt: true,
  lastLoginAt: true,
};

/**
 * Authentication & session service (Member 3):
 * Google ID token verification, user provisioning/lookup by googleSub,
 * short-lived JWT access tokens, and hashed/rotating refresh tokens.
 *
 * @param {{
 *   getDb?: () => Promise<any>,
 *   now?: () => Date,
 *   getConfig?: () => ReturnType<typeof getAuthConfig>,
 *   verifyGoogleToken?: typeof verifyGoogleIdToken,
 * }} [deps]
 */
export function createAuthService({
  getDb = defaultGetDb,
  now = () => new Date(),
  getConfig = getAuthConfig,
  verifyGoogleToken = verifyGoogleIdToken,
} = {}) {
  function issueSessionTokens(user, config, currentTime) {
    const access = signAccessToken({
      sub: user.id,
      role: user.role,
      secret: config.accessSecret,
      expiresInSeconds: config.accessExpiresSeconds,
      issuer: config.issuer,
      nowMs: currentTime.getTime(),
    });
    const refresh = generateRefreshToken();
    const refreshExpiresAt = new Date(
      currentTime.getTime() + config.refreshExpiresMs
    );

    return { access, refresh, refreshExpiresAt };
  }

  async function startSession(tx, user, config, currentTime, userAgent) {
    const { access, refresh, refreshExpiresAt } = issueSessionTokens(
      user,
      config,
      currentTime
    );
    await tx.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: refresh.tokenHash,
        expiresAt: refreshExpiresAt,
        userAgent: userAgent ? String(userAgent).slice(0, 512) : null,
      },
    });
    return { user, access, refresh, refreshExpiresAt };
  }

  function sessionResponse(result, isNewUser) {
    return {
      tokenType: "Bearer",
      accessToken: result.access.token,
      expiresIn: result.access.expiresIn,
      expiresAt: result.access.expiresAt.toISOString(),
      refreshToken: result.refresh.token,
      refreshExpiresAt: result.refreshExpiresAt.toISOString(),
      isNewUser,
      user: formatAuthUser(result.user),
    };
  }

  function requireAdminIfAsked(user, loginAs) {
    if (loginAs === "admin" && String(user.role).toUpperCase() !== "ADMIN") {
      throw new AuthError(
        403,
        "ADMIN_ACCESS_DENIED",
        "Only admin accounts can sign in via Admin Login"
      );
    }
  }

  return {
    /**
     * Verifies a Flutter Google Sign-In ID token, creates or updates the user
     * keyed by stable `googleSub`, and issues access + refresh tokens.
     *
     * @param {{ idToken: string, loginAs?: "student" | "admin", userAgent?: string | null }} input
     */
    async loginWithGoogle({ idToken, loginAs = "student", userAgent = null }) {
      const config = getConfig();
      if (config.googleClientIds.length === 0) {
        throw new AuthError(
          503,
          "GOOGLE_AUTH_NOT_CONFIGURED",
          "Google Sign-In is not configured on this server"
        );
      }

      const currentTime = now();
      const verified = await verifyGoogleToken(idToken, {
        clientIds: config.googleClientIds,
        allowedEmailDomains: config.allowedEmailDomains,
        nowMs: currentTime.getTime(),
      });

      if (!verified.ok) {
        const mapped = GOOGLE_FAILURE_MAP[verified.reason] ?? [
          401,
          "INVALID_GOOGLE_TOKEN",
          "Invalid Google ID token",
        ];
        throw new AuthError(mapped[0], mapped[1], mapped[2]);
      }

      const { claims } = verified;
      const db = await getDb();

      const result = await db.$transaction(async (tx) => {
        let isNewUser = false;
        let user = await tx.user.findUnique({
          where: { googleSub: claims.googleSub },
          select: USER_AUTH_SELECT,
        });

        if (!user) {
          const byEmail = await tx.user.findUnique({
            where: { email: claims.email },
            select: USER_AUTH_SELECT,
          });

          if (byEmail) {
            if (byEmail.googleSub && byEmail.googleSub !== claims.googleSub) {
              throw new AuthError(
                409,
                "ACCOUNT_CONFLICT",
                "This email is already linked to another Google account"
              );
            }
            if (!byEmail.isActive || byEmail.deletedAt !== null) {
              throw new AuthError(
                403,
                "USER_INACTIVE",
                "User account is inactive or deleted"
              );
            if (!byEmail.emailVerified) {
              await tx.refreshToken.updateMany({
               where: { userId: byEmail.id, revokedAt: null },
               data: { revokedAt: currentTime },
             });
}
            }
            user = await tx.user.update({
              where: { id: byEmail.id },
              data: {
                googleSub: claims.googleSub,
                emailVerified: claims.emailVerified,
                name: claims.name,
                pictureUrl: claims.pictureUrl,
                lastLoginAt: currentTime,
                // An email-registered account never proved it owns this address, so a
                // password set earlier must not survive Google linking (prevents
                // pre-registration account takeover).
                ...(byEmail.emailVerified ? {} : { passwordHash: null }),
              },
              select: USER_AUTH_SELECT,
            });
          } else {
            isNewUser = true;
            user = await tx.user.create({
              data: {
                googleSub: claims.googleSub,
                email: claims.email,
                emailVerified: claims.emailVerified,
                name: claims.name,
                pictureUrl: claims.pictureUrl,
                role: "STUDENT",
                isActive: true,
                lastLoginAt: currentTime,
              },
              select: USER_AUTH_SELECT,
            });
          }
        } else {
          if (!user.isActive || user.deletedAt !== null) {
            throw new AuthError(
              403,
              "USER_INACTIVE",
              "User account is inactive or deleted"
            );
          }

          user = await tx.user.update({
            where: { id: user.id },
            data: {
              email: claims.email,
              emailVerified: claims.emailVerified,
              name: claims.name,
              pictureUrl: claims.pictureUrl,
              lastLoginAt: currentTime,
            },
            select: USER_AUTH_SELECT,
          });
        }

        if (loginAs === "admin" && String(user.role).toUpperCase() !== "ADMIN") {
          throw new AuthError(
            403,
            "ADMIN_ACCESS_DENIED",
            "Only admin accounts can sign in via Admin Login"
          );
        }

        const { access, refresh, refreshExpiresAt } = issueSessionTokens(
          user,
          config,
          currentTime
        );

        await tx.refreshToken.create({
          data: {
            userId: user.id,
            tokenHash: refresh.tokenHash,
            expiresAt: refreshExpiresAt,
            userAgent: userAgent ? String(userAgent).slice(0, 512) : null,
          },
        });

        return { user, access, refresh, refreshExpiresAt, isNewUser };
      });

      return {
        tokenType: "Bearer",
        accessToken: result.access.token,
        expiresIn: result.access.expiresIn,
        expiresAt: result.access.expiresAt.toISOString(),
        refreshToken: result.refresh.token,
        refreshExpiresAt: result.refreshExpiresAt.toISOString(),
        isNewUser: result.isNewUser,
        user: formatAuthUser(result.user),
      };
    },

    /**
     * Email sign-up: creates a STUDENT account with a scrypt password hash and signs it in.
     * Admin addresses (POINTS_ADMIN_EMAIL / ADMIN_EMAIL) cannot be self-registered.
     *
     * @param {{ email: string, password: string, name: string, userAgent?: string | null }} input
     */
    async registerWithEmail({ email, password, name, userAgent = null }) {
      const config = getConfig();

      if (config.reservedEmails.includes(email)) {
        throw new AuthError(
          403,
          "RESERVED_EMAIL",
          "This email address cannot be registered here"
        );
      }

      const domain = email.slice(email.lastIndexOf("@") + 1);
      if (
        config.allowedEmailDomains.length > 0 &&
        !config.allowedEmailDomains.includes(domain)
      ) {
        throw new AuthError(
          403,
          "DISALLOWED_EMAIL_DOMAIN",
          "This email domain is not allowed to sign up"
        );
      }

      const passwordHash = await hashPassword(password);
      const currentTime = now();
      const db = await getDb();

      let result;
      try {
        result = await db.$transaction(async (tx) => {
          const user = await tx.user.create({
            data: {
              email,
              emailVerified: false,
              passwordHash,
              name,
              role: "STUDENT",
              isActive: true,
              lastLoginAt: currentTime,
            },
            select: USER_AUTH_SELECT,
          });
          return startSession(tx, user, config, currentTime, userAgent);
        });
      } catch (err) {
        if (err?.code === "P2002") {
          throw new AuthError(
            409,
            "EMAIL_ALREADY_REGISTERED",
            "An account with this email already exists"
          );
        }
        throw err;
      }

      return sessionResponse(result, true);
    },

    /**
     * Email sign-in. Unknown email and wrong password return the same generic error and
     * cost the same time (no account enumeration). `loginAs: "admin"` additionally
     * requires an ADMIN account, matching the Google flow.
     *
     * @param {{ email: string, password: string, loginAs?: "student" | "admin", userAgent?: string | null }} input
     */
    async loginWithEmail({ email, password, loginAs = "student", userAgent = null }) {
      const config = getConfig();
      const currentTime = now();
      const db = await getDb();

      const found = await db.user.findUnique({
        where: { email },
        select: { ...USER_AUTH_SELECT, passwordHash: true },
      });

      const valid = found
        ? await verifyPassword(password, found.passwordHash)
        : await burnPasswordCheck(password);
      if (!found || !valid) {
        throw new AuthError(401, "INVALID_CREDENTIALS", "Invalid email or password");
      }
      if (!found.isActive || found.deletedAt !== null) {
        throw new AuthError(403, "USER_INACTIVE", "User account is inactive or deleted");
      }
      requireAdminIfAsked(found, loginAs);

      const result = await db.$transaction(async (tx) => {
        const user = await tx.user.update({
          where: { id: found.id },
          data: { lastLoginAt: currentTime },
          select: USER_AUTH_SELECT,
        });
        return startSession(tx, user, config, currentTime, userAgent);
      });

      return sessionResponse(result, false);
    },

    /**
     * Rotates a valid refresh token and issues a fresh access + refresh pair.
     * Detects reuse of already-revoked tokens and revokes the user's sessions.
     *
     * @param {{ refreshToken: string, userAgent?: string | null }} input
     */
    async refreshSession({ refreshToken, userAgent = null }) {
      const config = getConfig();
      const currentTime = now();
      const db = await getDb();
      const tokenHash = hashRefreshToken(refreshToken);

      const stored = await db.refreshToken.findUnique({
        where: { tokenHash },
        select: {
          id: true,
          userId: true,
          expiresAt: true,
          revokedAt: true,
          user: { select: USER_AUTH_SELECT },
        },
      });

      if (!stored) {
        throw new AuthError(401, "INVALID_REFRESH_TOKEN", "Invalid refresh token");
      }

      if (stored.revokedAt) {
        // Possible token theft/replay: revoke all active sessions for this user.
        await db.refreshToken.updateMany({
          where: { userId: stored.userId, revokedAt: null },
          data: { revokedAt: currentTime },
        });
        throw new AuthError(
          401,
          "REFRESH_TOKEN_REVOKED",
          "Refresh token has been revoked"
        );
      }

      if (stored.expiresAt <= currentTime) {
        throw new AuthError(
          401,
          "REFRESH_TOKEN_EXPIRED",
          "Refresh token has expired"
        );
      }

      if (
        !stored.user ||
        !stored.user.isActive ||
        stored.user.deletedAt !== null
      ) {
        throw new AuthError(
          403,
          "USER_INACTIVE",
          "User account is inactive or deleted"
        );
      }

      const rotated = await db.$transaction(async (tx) => {
        const revoked = await tx.refreshToken.updateMany({
          where: { id: stored.id, revokedAt: null },
          data: { revokedAt: currentTime },
        });

        if (revoked.count === 0) {
          throw new AuthError(
            401,
            "REFRESH_TOKEN_REVOKED",
            "Refresh token has already been used"
          );
        }

        const tokens = issueSessionTokens(stored.user, config, currentTime);
        await tx.refreshToken.create({
          data: {
            userId: stored.user.id,
            tokenHash: tokens.refresh.tokenHash,
            expiresAt: tokens.refreshExpiresAt,
            userAgent: userAgent ? String(userAgent).slice(0, 512) : null,
          },
        });

        return tokens;
      });

      return {
        tokenType: "Bearer",
        accessToken: rotated.access.token,
        expiresIn: rotated.access.expiresIn,
        expiresAt: rotated.access.expiresAt.toISOString(),
        refreshToken: rotated.refresh.token,
        refreshExpiresAt: rotated.refreshExpiresAt.toISOString(),
        user: formatAuthUser(stored.user),
      };
    },

    /**
     * Revokes a single refresh token (idempotent logout).
     * @param {{ refreshToken: string }} input
     */
    async logout({ refreshToken }) {
      const db = await getDb();
      const currentTime = now();
      const tokenHash = hashRefreshToken(refreshToken);

      await db.refreshToken.updateMany({
        where: { tokenHash, revokedAt: null },
        data: { revokedAt: currentTime },
      });

      return { loggedOut: true };
    },

    /**
     * Revokes all active refresh tokens for the authenticated user.
     * @param {{ userId: string }} input
     */
    async logoutAll({ userId }) {
      if (!userId) {
        throw new AuthError(401, "UNAUTHENTICATED", "Authentication required");
      }
      const db = await getDb();
      const currentTime = now();

      const res = await db.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: currentTime },
      });

      return { loggedOut: true, revokedSessions: res.count };
    },

    /**
     * Returns the current authenticated user's identity record.
     * @param {string} userId
     */
    async getMe(userId) {
      if (!userId) {
        throw new AuthError(401, "UNAUTHENTICATED", "Authentication required");
      }
      const db = await getDb();
      const user = await db.user.findUnique({
        where: { id: userId },
        select: USER_AUTH_SELECT,
      });

      if (!user) {
        throw new AuthError(401, "UNAUTHENTICATED", "Authenticated user not found");
      }
      if (!user.isActive || user.deletedAt !== null) {
        throw new AuthError(
          403,
          "USER_INACTIVE",
          "User account is inactive or deleted"
        );
      }

      return { user: formatAuthUser(user) };
    },
  };
}

const defaultAuthService = createAuthService();

export const loginWithGoogle = (...args) =>
  defaultAuthService.loginWithGoogle(...args);
export const refreshSession = (...args) =>
  defaultAuthService.refreshSession(...args);
export const logout = (...args) => defaultAuthService.logout(...args);
export const logoutAll = (...args) => defaultAuthService.logoutAll(...args);
export const getMe = (...args) => defaultAuthService.getMe(...args);
export const registerWithEmail = (...args) => defaultAuthService.registerWithEmail(...args);
export const loginWithEmail = (...args) => defaultAuthService.loginWithEmail(...args);