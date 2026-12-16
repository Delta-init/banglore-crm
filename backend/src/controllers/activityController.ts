import type { NextFunction, Response } from "express";
import { Types } from "mongoose";
import type { AuthenticatedRequest } from "../types/index.js";
import { sendError, sendSuccess } from "../utils/response.js";
import { recordTracked, timelineFor, type TrackedEvent } from "../services/activityLogService.js";
import { listTimeSpent, recordHeartbeat } from "../services/activityTimeService.js";
import { heartbeatSchema, timeSpentQuery } from "../validations/activityValidation.js";

/* ── The activity log (ported from the Draw CRM, 2026-12-12) ───────────────────────────────────────────────────── */

// POST /api/v1/activity/track — anyone signed in: the pages they opened and the recordings they listened to.
export async function trackHandler(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    // A super admin impersonating someone is not that person.
    if (req.user?.impersonatedBy) { sendSuccess(res, "OK", { kept: 0 }); return; }
    const events = Array.isArray((req.body as { events?: unknown })?.events) ? ((req.body as { events: TrackedEvent[] }).events) : null;
    if (!events) { sendError(res, "events must be a list", 400); return; }
    sendSuccess(res, "OK", { kept: await recordTracked(req.user!.userId, events) });
  } catch (err) {
    next(err);
  }
}

// GET /api/v1/activity/timeline?userId=&day=YYYY-MM-DD — one person's day, everything they did. Super Admin only.
export async function timelineHandler(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const role = req.user?.role;
    if (!(role?.isSystemRole && role.roleName === "Super Admin")) { sendError(res, "Only a Super Admin sees the timeline", 403); return; }
    const userId = String(req.query.userId ?? "");
    const day = String(req.query.day ?? "");
    if (!Types.ObjectId.isValid(userId)) { sendError(res, "Pick a person", 400); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) { sendError(res, "day must be YYYY-MM-DD", 400); return; }
    sendSuccess(res, "Timeline", await timelineFor(userId, day));
  } catch (err) {
    next(err);
  }
}

/* ── Time spent (from the Sales CRM, 2026-12-16) ───────────────────────────────────────────────────────────────── */

const isSuperAdmin = (req: AuthenticatedRequest): boolean =>
  Boolean(req.user?.role?.isSystemRole && req.user.role.roleName === "Super Admin");

// POST /api/v1/activity/heartbeat — anyone signed in, every minute: { active } = used the CRM in the last minute.
export async function heartbeatHandler(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const parsed = heartbeatSchema.safeParse(req.body);
    if (!parsed.success) { sendError(res, "Validation failed", 400, parsed.error.flatten()); return; }
    // A super admin impersonating someone is not that person (as /track).
    if (req.user?.impersonatedBy) { sendSuccess(res, "OK"); return; }
    await recordHeartbeat(req.user!.userId, parsed.data.active);
    sendSuccess(res, "OK");
  } catch (err) {
    next(err);
  }
}

// GET /api/v1/activity/time-spent?from=&to=&teamId=&search= — active time per person over a range of India days.
// Super Admin only, as the timeline (there is no "activity" permission box here).
export async function timeSpentHandler(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!isSuperAdmin(req)) { sendError(res, "Only a Super Admin sees time spent", 403); return; }
    const parsed = timeSpentQuery.safeParse(req.query);
    if (!parsed.success) { sendError(res, "Validation failed", 400, parsed.error.flatten()); return; }
    sendSuccess(res, "Time spent", await listTimeSpent(parsed.data));
  } catch (err) {
    next(err);
  }
}
