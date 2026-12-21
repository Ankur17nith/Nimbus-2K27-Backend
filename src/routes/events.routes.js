import express from "express";
import { optionalAuth } from "../middleware/auth.middleware.js";
import { getEventById, listEvents } from "../controllers/events.controller.js";

const router = express.Router();

router.get("/", optionalAuth, listEvents);
router.get("/:id", optionalAuth, getEventById);

export default router;
