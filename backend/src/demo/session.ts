import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { User } from "../models/User.js";
import { signAccessToken, signRefreshToken } from "../utils/jwt.js";
import { sendError } from "../utils/response.js";
import { DEMO_ADMIN } from "./people.js";

/*
 * Signing in to the demo (demo/inside.ts) — used in the demo's own process only. Every visitor is the same made-up
 * Super Admin: they may add, change and delete as one, and it is all thrown away when the demo closes. What they may
 * not do is lock the next visitor out: that account, its password and the Super Admin role stay as they are.
 */
const spent = new Map<string, number>();

/** Root's pass for one opening → a normal session as the demo's Super Admin; null when the pass is not good. */
export async function demoSignIn(pass: string): Promise<{ accessToken: string; refreshToken: string; user: unknown } | null> {
  let jti = "";
  try {
    const p = jwt.verify(pass, process.env.DEMO_LAUNCH_KEY || "", { algorithms: ["HS256"], audience: "portal-demo" }) as { jti?: string };
    jti = p.jti ?? "";
  } catch { return null; }
  for (const [k, at] of spent) if (Date.now() - at > 600_000) spent.delete(k);
  if (!jti || spent.has(jti)) return null;
  spent.set(jti, Date.now());
  const user = await User.findById(DEMO_ADMIN.id).populate("role");
  if (!user) return null;
  const who = { userId: DEMO_ADMIN.id, email: user.email, roleId: DEMO_ADMIN.roleId };
  return { accessToken: signAccessToken(who), refreshToken: signRefreshToken(who), user: user.toJSON() };
}

const KEPT = new RegExp(`^/api/v1/(users/${DEMO_ADMIN.id}|roles/${DEMO_ADMIN.roleId}|auth/change-password)(/|$)`, "i");

export function demoGuard(req: Request, res: Response, next: NextFunction): void {
  // Read as the routes read it: an id written with %-codes is the same id.
  let path = req.path;
  try { path = decodeURIComponent(path); } catch { /* the routes refuse it too */ }
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && KEPT.test(path) && !/\/impersonate$/.test(path)) {
    sendError(res, "The demo's own account stays as it is, so the next visitor can sign in. Everything else can be changed.", 403);
    return;
  }
  next();
}
