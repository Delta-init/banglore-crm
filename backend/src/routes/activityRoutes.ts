import { Router } from "express";
import { authenticate } from "../middleware/auth.js";
import { trackHandler, timelineHandler } from "../controllers/activityController.js";

const router = Router();

// Everyone signed in reports the pages they open and the recordings they listen to (2026-12-12).
router.post("/track", authenticate, trackHandler);
// One person's day, everything they did — the Super Admin only (checked in the handler).
router.get("/timeline", authenticate, timelineHandler);

export default router;
