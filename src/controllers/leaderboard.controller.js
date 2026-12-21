import * as defaultLeaderboardService from "../services/leaderboard.service.js";
import { validateLeaderboardQuery } from "../services/leaderboard.service.js";

/**
 * Creates the Leaderboard HTTP controller.
 * @param {Pick<typeof defaultLeaderboardService, "getStudentsLeaderboard" | "getClubsLeaderboard">} [leaderboardService]
 */
export function createLeaderboardController(
  leaderboardService = defaultLeaderboardService
) {
  return {
    async getStudents(req, res, next) {
      try {
        const { limit, offset } = validateLeaderboardQuery(req.query);
        const currentUserId = req.user?.id ?? null;
        const data = await leaderboardService.getStudentsLeaderboard({
          limit,
          offset,
          currentUserId,
        });
        res.status(200).json({ success: true, data });
      } catch (err) {
        next(err);
      }
    },

    async getClubs(req, res, next) {
      try {
        const { limit, offset } = validateLeaderboardQuery(req.query);
        const data = await leaderboardService.getClubsLeaderboard({
          limit,
          offset,
        });
        res.status(200).json({ success: true, data });
      } catch (err) {
        next(err);
      }
    },
  };
}

const defaultController = createLeaderboardController();

export const getStudentsLeaderboard = defaultController.getStudents;
export const getClubsLeaderboard = defaultController.getClubs;
