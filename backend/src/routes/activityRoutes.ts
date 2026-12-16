import { Router } from "express";
import { authenticate } from "../middleware/auth.js";
import { trackHandler, timelineHandler, heartbeatHandler, timeSpentHandler } from "../controllers/activityController.js";

const router = Router();

// Everyone signed in reports the pages they open and the recordings they listen to (2026-12-12).
router.post("/track", authenticate, trackHandler);
// One person's day, everything they did — the Super Admin only (checked in the handler).
router.get("/timeline", authenticate, timelineHandler);
// Everyone signed in: the website's once-a-minute heartbeat, counting active minutes (2026-12-16).
router.post("/heartbeat", authenticate, heartbeatHandler);
// Time spent per person over a week, a month or any range — the Super Admin only (checked in the handler, 2026-12-16).
router.get("/time-spent", authenticate, timeSpentHandler);

export default router;
