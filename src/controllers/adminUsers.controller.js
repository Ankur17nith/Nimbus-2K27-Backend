import * as defaultAdminUsersService from "../services/adminUsers.service.js";
import { validateUuidParam } from "../validators/qr.validator.js";
import {
  validateUpdateUserRoleBody,
  validateUpdateUserStatusBody,
} from "../validators/adminUsers.validator.js";

/**
 * Admin-only user management HTTP controller.
 * @param {Pick<typeof defaultAdminUsersService, "updateUserRole" | "updateUserStatus">} [service]
 */
export function createAdminUsersController(service = defaultAdminUsersService) {
  return {
    async updateRole(req, res, next) {
      try {
        const userId = validateUuidParam(req.params?.userId, "userId");
        const { role } = validateUpdateUserRoleBody(req.body);
        const data = await service.updateUserRole(userId, role, req.user);
        res.status(200).json({ success: true, data });
      } catch (err) {
        next(err);
      }
    },

    async updateStatus(req, res, next) {
      try {
        const userId = validateUuidParam(req.params?.userId, "userId");
        const { isActive } = validateUpdateUserStatusBody(req.body);
        const data = await service.updateUserStatus(userId, isActive, req.user);
        res.status(200).json({ success: true, data });
      } catch (err) {
        next(err);
      }
    },
  };
}

const defaultController = createAdminUsersController();

export const updateUserRole = defaultController.updateRole;
export const updateUserStatus = defaultController.updateStatus;
