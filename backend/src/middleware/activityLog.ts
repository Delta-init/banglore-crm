import type { NextFunction, Request, Response } from "express";
import { Types } from "mongoose";
import type { AuthenticatedRequest } from "../types/index.js";
import { ActivityEvent, type ActivityKind } from "../models/ActivityEvent.js";

/*
 * The activity log's server half (ported from the Draw CRM, 2026-12-12): once a request has been answered, a
 * signed-in person's save, delete, upload or export is written as one line. Only who, what and to what: never the
 * body. Reading pages and listening to recordings is the website's half (POST /activity/track); sign-ins and
 * sign-outs are written by the auth handlers. Never slows or fails the request.
 */

/**
 * Asked all the time, or not something a person did: the page log itself, signing in / out (written by the auth
 * handlers), the currency the website syncs on its own, push subscriptions, and the server-to-server / public routes.
 */
const SKIP = [
  /^\/api\/v1\/activity\/(track|heartbeat)/, // heartbeat: every minute, not something a person did (2026-12-16)
  /^\/api\/v1\/auth\/(refresh-token|login|logout|sso-login|preferences)/,
  /^\/api\/v1\/push/,
  /^\/api\/v1\/service\//,
  /^\/api\/v1\/public\//,
];
const ID = /^[0-9a-f]{24}$/i;
const WORDS: Record<string, string> = { POST: "Added", PUT: "Changed", PATCH: "Changed", DELETE: "Deleted" };

/** The thing a path names: the segment before its first id ("/leads/6a…/notes" → lead 6a…). */
export function targetOf(path: string): { type: string; id: string } | null {
  const parts = path.split("/").filter(Boolean);
  const i = parts.findIndex((p) => ID.test(p));
  if (i <= 0) return null;
  return { type: parts[i - 1]!.replace(/s$/, ""), id: parts[i]! };
}

/** "/api/v1/leads/6a…/status" → "leads/:id/status" — the route, without its ids, for reading. */
export function routeOf(path: string): string {
  return path.replace(/^\/api\/v1\//, "").split("/").map((p) => (ID.test(p) ? ":id" : p)).join("/");
}

/** One line for a request, or null when it is not one to keep. */
export function lineFor(method: string, path: string): { kind: ActivityKind; label: string } | null {
  if (!path.startsWith("/api/v1/")) return null;
  if (SKIP.some((r) => r.test(path))) return null;
  const route = routeOf(path);
  if (method === "GET") {
    // reports/export/excel, users/:id/export-pdf, teams/:id/export-pdf …
    if (/(^|\/)(export|download)([-/]|$)|\.(xlsx|csv|pdf)$/.test(route)) return { kind: "export", label: `Exported ${route.split("/")[0]}` };
    return null;
  }
  const verb = WORDS[method];
  if (!verb) return null;
  return { kind: "action", label: `${verb} · ${route}` };
}

export function activityLog(req: Request, res: Response, next: NextFunction): void {
  const path = req.originalUrl.split("?")[0] ?? "";
  const line = lineFor(req.method, path);
  if (!line) return next();
  res.on("finish", () => {
    const user = (req as AuthenticatedRequest).user;
    // Nobody signed in; or a super admin impersonating someone — not that person's doing.
    if (!user?.userId || !Types.ObjectId.isValid(user.userId) || user.impersonatedBy) return;
    // A refused export wasn't made; a refused save still says someone tried.
    if (line.kind !== "action" && res.statusCode >= 400) return;
    ActivityEvent.create({
      user: new Types.ObjectId(user.userId), kind: line.kind, path: path.slice(0, 300), label: line.label.slice(0, 200),
      method: req.method, status: res.statusCode, target: targetOf(path),
    }).catch((err) => console.error("[activity-log] not written:", err instanceof Error ? err.message : err));
  });
  next();
}
