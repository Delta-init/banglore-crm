import { Types } from "mongoose";
import { ActivityDay } from "../models/ActivityDay.js";
import { Team } from "../models/Team.js";
import { User } from "../models/User.js";

/*
 * Time spent in the CRM (2026-12-16, from the Sales CRM): the website's minute-by-minute heartbeat counts each
 * person's active minutes per India day, and the Activity page's Time spent tab adds them up over a range of days.
 */

/** Days are India days. */
export const ACTIVITY_TIMEZONE = "Asia/Kolkata";

/** "2026-12-16" — `at`'s calendar date in `timeZone`. */
export function localDayKey(timeZone: string, at: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The website's heartbeat. `active`: someone used the CRM in the last minute. Counts one active minute per clock
 * minute, however many tabs are open.
 */
export async function recordHeartbeat(userId: string, active: boolean, now: Date = new Date()): Promise<void> {
  if (!active) return;
  const user = new Types.ObjectId(userId);
  const day = localDayKey(ACTIVITY_TIMEZONE, now);
  const minute = Math.floor(now.getTime() / 60_000);
  const counted = await ActivityDay.updateOne(
    { user, day, lastMinute: { $lt: minute } },
    { $inc: { activeMinutes: 1 }, $set: { lastMinute: minute, lastActiveAt: now } }
  );
  if (!counted.matchedCount) {
    // The day's first active minute — or another tab already counted this one.
    try {
      await ActivityDay.create({ user, day, activeMinutes: 1, firstActiveAt: now, lastActiveAt: now, lastMinute: minute });
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
    }
  }
}

export interface TimeSpentPersonDTO {
  id: string;
  name: string;
  email: string;
  role: string;
  superAdmin: boolean;
  teams: string[];
  /** Active minutes over the whole range. */
  totalMinutes: number;
  /** Days with at least one active minute. */
  daysActive: number;
  /** Active minutes per day ("YYYY-MM-DD"), only the days with any. */
  perDay: Record<string, number>;
}

export interface TimeSpentResponse {
  from: string;
  to: string;
  timezone: string;
  items: TimeSpentPersonDTO[];
  totalMinutes: number;
}

/**
 * Time spent per person by week and month: the minutes someone actually used the CRM (the heartbeat's active
 * minutes), added up over a range of days. Everyone not deactivated is listed, the most time first; nobody's
 * minutes are made up.
 */
export async function listTimeSpent(q: { from: string; to: string; teamId?: string; search?: string }): Promise<TimeSpentResponse> {
  const filter: Record<string, unknown> = { status: { $ne: "inactive" } };
  if (q.teamId) {
    const team = await Team.findById(q.teamId).select("leaders members").lean();
    filter._id = { $in: team ? [...team.leaders, ...team.members] : [] };
  }
  if (q.search) {
    const rx = new RegExp(escapeRegex(q.search), "i");
    filter.$or = [{ name: rx }, { email: rx }];
  }
  const users = await User.find(filter)
    .select("name email role")
    .populate("role", "roleName isSystemRole")
    .lean<Array<{ _id: Types.ObjectId; name: string; email: string; role?: { roleName?: string; isSystemRole?: boolean } | null }>>();
  const ids = users.map((u) => u._id);

  const [days, teams] = await Promise.all([
    ActivityDay.find({ user: { $in: ids }, day: { $gte: q.from, $lte: q.to }, activeMinutes: { $gt: 0 } })
      .select("user day activeMinutes")
      .lean<Array<{ user: Types.ObjectId; day: string; activeMinutes: number }>>(),
    Team.find({ $or: [{ members: { $in: ids } }, { leaders: { $in: ids } }] })
      .select("name members leaders")
      .lean<Array<{ name: string; members: Types.ObjectId[]; leaders: Types.ObjectId[] }>>(),
  ]);

  const teamsOf = new Map<string, string[]>();
  for (const t of teams) {
    for (const m of [...t.leaders, ...t.members].map(String)) {
      const list = teamsOf.get(m) ?? [];
      if (!list.includes(t.name)) list.push(t.name);
      teamsOf.set(m, list);
    }
  }
  const perUser = new Map<string, Record<string, number>>();
  for (const d of days) {
    const id = String(d.user);
    const map = perUser.get(id) ?? {};
    map[d.day] = (map[d.day] ?? 0) + d.activeMinutes;
    perUser.set(id, map);
  }

  const items: TimeSpentPersonDTO[] = users.map((u) => {
    const id = String(u._id);
    const perDay = perUser.get(id) ?? {};
    const minutes = Object.values(perDay);
    return {
      id,
      name: u.name,
      email: u.email,
      role: u.role?.roleName ?? "",
      superAdmin: Boolean(u.role?.isSystemRole && u.role.roleName === "Super Admin"),
      teams: teamsOf.get(id) ?? [],
      totalMinutes: minutes.reduce((a, b) => a + b, 0),
      daysActive: minutes.length,
      perDay,
    };
  });
  items.sort((a, b) => b.totalMinutes - a.totalMinutes || a.name.localeCompare(b.name));

  return { from: q.from, to: q.to, timezone: ACTIVITY_TIMEZONE, items, totalMinutes: items.reduce((a, i) => a + i.totalMinutes, 0) };
}
