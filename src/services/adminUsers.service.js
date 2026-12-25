import { HttpError } from "../utils/httpError.js";

async function defaultGetDb() {
  const mod = await import("../lib/prisma.js");
  return mod.prisma;
}

const ADMIN_USER_SELECT = {
  id: true,
  email: true,
  name: true,
  role: true,
  isActive: true,
  tokenVersion: true,
  deletedAt: true,
  updatedAt: true,
};

function formatAdminUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    isActive: user.isActive,
    updatedAt: user.updatedAt ? user.updatedAt.toISOString() : null,
  };
}

/**
 * Admin-only user management service (role changes and activation/deactivation).
 * Role changes and deactivations revoke refresh tokens and bump tokenVersion so
 * existing access tokens stop working immediately.
 *
 * @param {{ getDb?: () => Promise<any>, now?: () => Date }} [deps]
 */
export function createAdminUsersService({
  getDb = defaultGetDb,
  now = () => new Date(),
} = {}) {
  function requireAdmin(actor) {
    if (!actor?.id) {
      throw new HttpError(401, "Authentication required", "UNAUTHENTICATED");
    }
    if (String(actor.role ?? "").toUpperCase() !== "ADMIN") {
      throw new HttpError(403, "Only admins can manage users", "FORBIDDEN");
    }
  }

  return {
    async updateUserRole(targetUserId, role, actor) {
      requireAdmin(actor);
      if (targetUserId === actor.id) {
        throw new HttpError(409, "You cannot change your own role", "SELF_MODIFICATION_FORBIDDEN");
      }

      const db = await getDb();
      const currentTime = now();

      const updated = await db.$transaction(async (tx) => {
        const target = await tx.user.findUnique({
          where: { id: targetUserId },
          select: ADMIN_USER_SELECT,
        });
        if (!target || target.deletedAt !== null) {
          throw new HttpError(404, "User not found", "USER_NOT_FOUND");
        }
        if (target.role === role) {
          return target;
        }

        await tx.refreshToken.updateMany({
          where: { userId: targetUserId, revokedAt: null },
          data: { revokedAt: currentTime },
        });
        return tx.user.update({
          where: { id: targetUserId },
          data: {
            role,
            tokenVersion: { increment: 1 },
          },
          select: ADMIN_USER_SELECT,
        });
      });

      return { user: formatAdminUser(updated) };
    },

    async updateUserStatus(targetUserId, isActive, actor) {
      requireAdmin(actor);
      if (targetUserId === actor.id) {
        throw new HttpError(
          409,
          "You cannot change your own active status",
          "SELF_MODIFICATION_FORBIDDEN"
        );
      }

      const db = await getDb();
      const currentTime = now();

      const updated = await db.$transaction(async (tx) => {
        const target = await tx.user.findUnique({
          where: { id: targetUserId },
          select: ADMIN_USER_SELECT,
        });
        if (!target || target.deletedAt !== null) {
          throw new HttpError(404, "User not found", "USER_NOT_FOUND");
        }
        if (target.isActive === isActive) {
          return target;
        }

        if (!isActive) {
          await tx.refreshToken.updateMany({
            where: { userId: targetUserId, revokedAt: null },
            data: { revokedAt: currentTime },
          });
        }
        return tx.user.update({
          where: { id: targetUserId },
          data: {
            isActive,
            ...(!isActive ? { tokenVersion: { increment: 1 } } : {}),
          },
          select: ADMIN_USER_SELECT,
        });
      });

      return { user: formatAdminUser(updated) };
    },
  };
}

const defaultAdminUsersService = createAdminUsersService();

export const updateUserRole = (...args) =>
  defaultAdminUsersService.updateUserRole(...args);
export const updateUserStatus = (...args) =>
  defaultAdminUsersService.updateUserStatus(...args);
