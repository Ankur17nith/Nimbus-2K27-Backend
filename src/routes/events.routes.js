import express from "express";
import { getEventById, listEvents } from "../controllers/events.controller.js";

const router = express.Router();

// TODO (Member 3 integration): Attach optionalAuth (or requireAuth if Events
// requires sign-in) before these routes so `req.user.id` populates `hasMarked`.
router.get("/", listEvents);
router.get("/:id", getEventById);

export default router;
