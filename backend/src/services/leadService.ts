import { Lead } from "../models/Lead.js";
import { User } from "../models/User.js";
import { Team } from "../models/Team.js";
import { buildPagination } from "../utils/response.js";
import { emitTeamUpdate, emitToUser } from "../socket.js";
import { sendPushToUsers, notifyLeadAssignment } from "./pushService.js";
import { COUNTED_LEAD } from "../utils/countedPayments.js";
import type {
  LeadFilters,
  LeadStatus,
  LeadStats,
  ParsedLead,
  AutoAssignResult,
  ActivityAction,
  IRole,
} from "../types/index.js";

// Statuses that mark a lead as "closed/won" for leaderboard purposes
const CLOSING_STATUSES = new Set<LeadStatus>(["booking", "partialbooking", "closed"]);

// ─── Helpers ──────────────────────────────────────────────────────────────────

function buildPopulatedQuery(id: string) {
  return Lead.findById(id)
    .populate("reporter", "name email designation")
    .populate("assignedTo", "name email designation")
    .populate({
      path: "team",
      select: "name status leaders members",
      populate: [
        { path: "leaders", select: "name email designation" },
        { path: "members", select: "name email designation" },
      ],
    })
    .populate("course", "name amount bonusAmount status")
    .populate("notes.author", "name email")
    .populate("activityLogs.performedBy", "name email");
}

function addLog(
  lead: Awaited<ReturnType<typeof Lead.findById>> & {
    activityLogs: { push: (v: object) => void };
  },
  action: ActivityAction,
  description: string,
  performedBy: string,
  changes?: Record<string, { from: unknown; to: unknown }>,
) {
  lead.activityLogs.push({
    action,
    description,
    performedBy,
    changes,
    createdAt: new Date(),
  } as never);
}

// ── Emit last activity log to the lead's team room ────────────────────────────
async function emitActivity(lead: {
  _id: unknown;
  name: string;
  team?: unknown;
  activityLogs: unknown[];
}) {
  const teamId = lead.team ? String(lead.team) : null;
  if (!teamId) return;
  const log = lead.activityLogs[lead.activityLogs.length - 1] as Record<
    string,
    unknown
  >;
  if (!log) return;

  // Fetch performer name
  const performer = log.performedBy
    ? await User.findById(log.performedBy).select("name email").lean()
    : null;

  emitTeamUpdate(teamId, {
    _id: String(log._id ?? ""),
    type: "activity",
    action: log.action,
    description: log.description,
    performedBy: performer
      ? {
          _id: String(performer._id),
          name: performer.name,
          email: performer.email,
        }
      : null,
    leadId: String(lead._id),
    leadName: lead.name,
    changes: log.changes ?? undefined,
    createdAt: (log.createdAt as Date).toISOString(),
  });
}

// ── Notify team leaders about a lead event ────────────────────────────────────
async function notifyTeamLeaders(
  lead: { _id: unknown; name: string; team?: unknown },
  skipUserId: string,
  payload: {
    title: string;
    body: string;
    tag?: string;
    url?: string;
    data?: Record<string, unknown>;
  },
) {
  const teamId = lead.team ? String(lead.team) : null;
  if (!teamId) return;

  const teamDoc = await Team.findById(teamId).select("leaders").lean();
  if (!teamDoc) return;

  const leaderIds = (teamDoc.leaders as unknown as { toString(): string }[])
    .map((l) => l.toString())
    .filter((id) => id !== skipUserId);

  for (const lid of leaderIds) {
    emitToUser(lid, "notification", {
      ...payload,
      createdAt: new Date().toISOString(),
    });
  }
  sendPushToUsers(leaderIds, payload).catch(() => null);
}

// ── Return midnight UTC for the current IST calendar day ─────────────────────
function istMidnightUTC(): Date {
  const istOffset = 5.5 * 60 * 60 * 1000; // UTC+5:30
  const istNow = new Date(Date.now() + istOffset);
  const istMidnight = new Date(
    Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()),
  );
  return new Date(istMidnight.getTime() - istOffset);
}

// Build a createdAt range object ({ $gte, $lte }) from date-only strings.
// Returns null when neither bound is a valid date, so callers can skip the
// filter entirely. Used by getLeads, getLeadsByUser and getUserLeadStats so the
// date filter behaves identically everywhere.
function buildCreatedAtRange(dateFrom?: string, dateTo?: string): Record<string, Date> | null {
  const range: Record<string, Date> = {};
  if (dateFrom) {
    const from = new Date(dateFrom);
    from.setUTCHours(0, 0, 0, 0);
    if (!isNaN(from.getTime())) range.$gte = from;
  }
  if (dateTo) {
    const to = new Date(dateTo);
    to.setUTCHours(23, 59, 59, 999);
    if (!isNaN(to.getTime())) range.$lte = to;
  }
  return Object.keys(range).length > 0 ? range : null;
}

// A lead "belongs to" a date range if it was either CREATED or last
// ASSIGNED/SPLIT (assignedAt) within it. This makes "today's leads" include
// leads distributed (split) today even when they were created earlier, and is
// applied consistently by every lead-list + stats query. Returns the two
// conditions to OR together, or null when no range is given.
export function leadDateOrConditions(dateFrom?: string, dateTo?: string): Record<string, unknown>[] | null {
  const range = buildCreatedAtRange(dateFrom, dateTo);
  if (!range) return null;
  return [{ createdAt: range }, { assignedAt: range }];
}

// Merge one or more $or groups into a query. Two independent $or groups (e.g.
// the date match and the name/phone search) cannot both live at the top level,
// so when more than one group is present they are combined with $and.
export function applyOrGroups(
  query: Record<string, unknown>,
  ...groups: (Record<string, unknown>[] | null | undefined)[]
): void {
  const nonEmpty = groups.filter((g): g is Record<string, unknown>[] => Boolean(g && g.length));
  if (nonEmpty.length === 0) return;
  if (nonEmpty.length === 1) {
    query.$or = nonEmpty[0];
    return;
  }
  query.$and = nonEmpty.map((g) => ({ $or: g }));
}

// Normalize a status filter into a Mongo matcher. Accepts a single status or a
// comma-separated list ("followup,mia") -> { $in: [...] } for multi-select.
function buildStatusMatch(status?: string): string | { $in: string[] } | undefined {
  if (!status || status === "all") return undefined;
  const parts = status.split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return undefined;
  return parts.length === 1 ? parts[0] : { $in: parts };
}

// ── Auto-split a lead to a team member based on team settings ────────────────
async function autoSplitLead(
  teamId: string,
  leadId: string,
  performedById: string,
  overrideMemberIds?: string[],
  bypassSplitTime = false,
) {
  try {
    const team = await Team.findById(teamId)
      .populate("members", "_id")
      .populate("leaders", "_id")
      .lean();
    if (!team || !team.settings?.autoAssign) return;

    // ── splitTime gate — when a scheduled split time is configured, ALL leads
    //    are held (assignedTo = null) and queued in the Upcoming Batch regardless
    //    of what time they arrive. The scheduler fires once at splitTime each day
    //    and assigns everything accumulated since the last run.
    //    bypassSplitTime=true skips this gate (used by manual redistribute).
    //    LIVE strategy also skips the gate — live teams assign instantly on arrival.
    const splitStrategy: string = (team.settings as any)?.splitStrategy ?? "scheduled";
    if (!bypassSplitTime && splitStrategy !== "live") {
      const splitTime: string | null = (team.settings as any)?.splitTime ?? null;
      if (splitTime) return; // always hold — scheduler handles assignment at splitTime
    }

    const allMemberIds = [
      ...team.leaders.map((u: { _id: { toString(): string } }) =>
        u._id.toString(),
      ),
      ...team.members.map((u: { _id: { toString(): string } }) =>
        u._id.toString(),
      ),
    ].filter((id, i, arr) => arr.indexOf(id) === i);

    const inactiveSet = new Set(
      (team.inactiveMembers as unknown as { toString(): string }[]).map((id) =>
        id.toString(),
      ),
    );

    // Build absent-today set — entries matching today's AED date
    const todayMidnight = istMidnightUTC();
    const tomorrowMidnight = new Date(todayMidnight.getTime() + 86400000);
    const absentSet = new Set(
      (team.absentToday as unknown as { userId: { toString(): string }; date: Date }[])
        .filter((a) => a.date >= todayMidnight && a.date < tomorrowMidnight)
        .map((a) => a.userId.toString()),
    );

    // Priority: per-call override → team.settings.includedMembers → all members
    let includedSet: string[];
    if (overrideMemberIds && overrideMemberIds.length > 0) {
      includedSet = overrideMemberIds.filter((id) => allMemberIds.includes(id));
    } else {
      includedSet = (
        team.settings.includedMembers as unknown as { toString(): string }[]
      )
        .map((id) => id.toString())
        .filter((id) => allMemberIds.includes(id));
    }
    // Per-member source exclusions — a member never receives this lead's source.
    const leadSrcDoc = await Lead.findById(leadId).select("source").lean();
    const leadSource = ((leadSrcDoc?.source as string | undefined) ?? "").trim();
    const srcNorm = leadSource.toLowerCase();
    const exRaw = (team.settings as any)?.sourceExclusions;
    const exclusions: Record<string, string[]> =
      exRaw instanceof Map ? Object.fromEntries(exRaw) : (exRaw ?? {});
    const isExcludedForSource = (id: string): boolean =>
      !!srcNorm && !!exclusions[id]?.some((s) => s.trim().toLowerCase() === srcNorm);

    const pool = (includedSet.length > 0 ? includedSet : allMemberIds).filter(
      (id) => !inactiveSet.has(id) && !absentSet.has(id) && !isExcludedForSource(id),
    );

    if (pool.length === 0) return; // nobody eligible (e.g. all exclude this source) → stays unassigned

    // ── Assignee selection ──────────────────────────────────────────────────────
    let assigneeId: string;

    if (splitStrategy === "live") {
      // LIVE mode — SOURCE + TOTAL fair, per IST day: the lead goes to the pool
      // member with the fewest leads of THIS source today, tie-broken by fewest
      // total leads today, then stable pool order. Sources stay evenly spread AND
      // daily totals never drift more than 1 apart (a small source's single lead
      // flows to whoever is lowest overall, instead of whoever a blind rotation
      // points at). Each lead is assigned the instant it arrives.
      const liveDayStart = istMidnightUTC();
      const stats = await Promise.all(
        pool.map(async (id) => ({
          id,
          srcCount: leadSource
            ? await Lead.countDocuments({ assignedTo: id, assignedAt: { $gte: liveDayStart }, source: leadSource })
            : 0,
          totalCount: await Lead.countDocuments({ assignedTo: id, assignedAt: { $gte: liveDayStart } }),
        })),
      );
      let best = stats[0];
      for (const st of stats) {
        if (st.srcCount < best.srcCount || (st.srcCount === best.srcCount && st.totalCount < best.totalCount)) {
          best = st;
        }
      }
      assigneeId = best.id;
    } else {
      // SCHEDULED mode — EVEN ROUND-ROBIN PER BATCH.
      // Rotate a stored pointer across the present pool, one step per lead. Over a
      // batch of N this hands ~N/pool.length leads to each present member, and the
      // pointer persists across batches so consecutive batches stay balanced.
      //
      // We deliberately do NOT pick "the member with the fewest cumulative leads"
      // (the old equal_load and roundRobinStartDate paths). Cumulative balancing
      // dumps the ENTIRE catch-up backlog onto a returning-absent member in a
      // single batch — e.g. someone back from one day off received 74 of 97 leads.
      // See scripts/test-split-scheduler.ts (Case 2) for the reproduction, and
      // scripts/report-daily-splits.ts for the production evidence. Even round-robin
      // gives a returning member only their fair share of today's batch instead.
      const idx = (team.settings.roundRobinIndex ?? 0) % pool.length;
      assigneeId = pool[idx];
      await Team.updateOne(
        { _id: teamId },
        { $set: { "settings.roundRobinIndex": (idx + 1) % pool.length } },
      );
    }

    const user = await User.findById(assigneeId).select("_id name").lean();
    if (!user) return;

    await Lead.updateOne(
      { _id: leadId },
      {
        $set: {
          assignedTo: user._id,
          status: "assigned",
          assignedAt: new Date(),
        },
      },
    );

    // Guard: activityLogs.performedBy is an ObjectId ref. If a caller passes a
    // non-ObjectId (e.g. the legacy "system" string), fall back to the assignee
    // so the log write never throws.
    const performer = /^[0-9a-fA-F]{24}$/.test(performedById)
      ? performedById
      : assigneeId;

    await Lead.updateOne(
      { _id: leadId },
      {
        $push: {
          activityLogs: {
            action: "lead_assigned",
            description: `Auto-assigned to "${user.name}" via ${splitStrategy === "live" ? "live split (source + total fair)" : team.settings.splitMode === "equal_load" ? "equal load" : "round robin"}`,
            performedBy: performer,
            createdAt: new Date(),
          },
        },
      },
    );

    const splitLead = await Lead.findById(leadId).select("name").lean();
    void notifyLeadAssignment(
      assigneeId,
      leadId,
      splitLead?.name ?? "",
      emitToUser,
    );
  } catch (err) {
    console.error("[autoSplitLead] error:", err);
  }
}

// Public wrapper so teamController can call autoSplitLead without coupling to LeadService class
export async function autoSplitLeadPublic(
  teamId: string,
  leadId: string,
  performedById: string,
  overrideMemberIds?: string[],
  bypassSplitTime = false,
) {
  return autoSplitLead(teamId, leadId, performedById, overrideMemberIds, bypassSplitTime);
}

// ─── LeadService ──────────────────────────────────────────────────────────────

export class LeadService {
  // ── Create ──────────────────────────────────────────────────────────────────
  async createLead(
    data: ParsedLead & {
      status?: LeadStatus;
      assignedTo?: string;
      course?: string | null;
      team?: string | null;
    },
    reporterId: string,
  ) {
    // If no team was selected, auto-detect the creator's team so the lead
    // is visible to the team leader and shows up in team-scoped reports.
    let resolvedTeamId = data.team || null;
    if (!resolvedTeamId) {
      const creatorTeam = await Team.findOne({
        $or: [{ members: reporterId }, { leaders: reporterId }],
        status: "active",
      })
        .select("_id")
        .lean();
      if (creatorTeam) {
        resolvedTeamId = creatorTeam._id.toString();
      }
    }

    const lead = await Lead.create({
      ...data,
      team: resolvedTeamId,
      assignedAt: data.assignedTo ? new Date() : null,
      reporter: reporterId,
      activityLogs: [
        {
          action: "lead_created",
          description: "Lead was created",
          performedBy: reporterId,
          createdAt: new Date(),
        },
      ],
    });

    return buildPopulatedQuery(lead._id.toString());
  }

  // ── List ─────────────────────────────────────────────────────────────────────
  async getLeads(filters: LeadFilters, userId?: string, userRole?: IRole) {
    const page = Math.max(1, parseInt(filters.page ?? "1", 10));
    const limit = Math.min(
      300,
      Math.max(1, parseInt(filters.limit ?? "10", 10)),
    );
    const skip = (page - 1) * limit;

    const query: Record<string, unknown> = {};

    // console.log( (userRole?.roleName === "Super Admin" || userRole?.roleName === "Reporter"),userRole,"NAKANANKA" )
    // ── Role-scoped visibility ────────────────────────────────────────────────
    const isSuperAdmin =
      userRole?.roleName === "Super Admin" || userRole?.roleName === "Reporter";

    if (!isSuperAdmin && userId) {
      // Check if the user is a leader of any team
      const leaderTeam = await Team.findOne({ leaders: userId }).select("_id");

      if (leaderTeam) {
        // Team leader: scoped to their team only
        query.team = leaderTeam._id;
      } else {
        // Regular member / BDE / any non-admin role: only their assigned leads
        query.assignedTo = userId;
      }
    }

    if (filters.status) query.status = filters.status;
    // Leads whose number came in again (repeatEnquiryService.ts).
    if (filters.cameAgain === "true") query.repeatCount = { $gte: 1 };
    // Asking for a reason implies the lost leads, so the status narrows itself:
    // "Unresponsive" with no status filter should not return an open lead that
    // happens to carry a stale reason.
    // 2026-12-14: works on its own whatever the status filter says; "all" means no reason filter.
    // (typed as a LostReason, but it arrives straight from the query string, where "all" can come too)
    if (filters.lostReason && (filters.lostReason as string) !== "all") {
      query.lostReason = filters.lostReason;
      query.status = "lost";
    }

    // Same gap lostReason had on the client: the leads page has controls for
    // these and builds them into its filters, but nothing here read them.
    // "true"/"false" only — anything else means no filter rather than a
    // coerced false, which would hide every lead.
    if (filters.demoScheduled === "true" || filters.demoScheduled === "false") {
      query.demoScheduled = filters.demoScheduled === "true";
    }
    if (filters.demoAttended === "true" || filters.demoAttended === "false") {
      query.demoAttended = filters.demoAttended === "true";
    }

    // Follow-up window, on the same day-boundary rule as the createdAt range.
    if (filters.followupFrom || filters.followupTo) {
      const followupRange: Record<string, Date> = {};
      if (filters.followupFrom) {
        const f = new Date(filters.followupFrom);
        f.setUTCHours(0, 0, 0, 0);
        if (!isNaN(f.getTime())) followupRange.$gte = f;
      }
      if (filters.followupTo) {
        const t = new Date(filters.followupTo);
        t.setUTCHours(23, 59, 59, 999);
        if (!isNaN(t.getTime())) followupRange.$lte = t;
      }
      if (Object.keys(followupRange).length > 0) query.lastFollowupDate = followupRange;
    }
    if (filters.assignedTo) {
      // "unassigned" is a sentinel meaning "no counsellor" → match null/missing.
      // Passing the raw string to Mongoose would throw an ObjectId CastError.
      query.assignedTo = filters.assignedTo === "unassigned" ? null : filters.assignedTo;
    }
    if (filters.team) query.team = filters.team;
    if (filters.reporter) query.reporter = filters.reporter;
    if (filters.course) query.course = filters.course;
    // One source, or several joined by commas (the Leads page's multi-select, 2026-11-12) — a lead with any of them.
    if (filters.source) {
      const sources = String(filters.source).split(",").map((x) => x.trim()).filter(Boolean);
      if (sources.length) query.source = { $in: sources.map((x) => new RegExp(x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")) };
    }

    // ── Split-date filter — matches assignedAt (when the lead was distributed),
    // independent of the created/assigned OR filter below. ──────────────────────
    const splitRange = buildCreatedAtRange(filters.splitDateFrom, filters.splitDateTo);
    if (splitRange) query.assignedAt = splitRange;

    // ── Date range (createdAt OR assignedAt/split date) + search ────────────────
    const dateConds = leadDateOrConditions(filters.dateFrom, filters.dateTo);
    const searchConds = filters.search
      ? (() => { const r = new RegExp(filters.search, "i"); return [{ name: r }, { email: r }, { phone: r }]; })()
      : null;
    applyOrGroups(query, dateConds, searchConds);

    const sortField = filters.sortBy ?? "createdAt";
    const sortOrder = filters.sortOrder === "asc" ? 1 : -1;

    const [leads, total] = await Promise.all([
      Lead.find(query)
        .populate("reporter", "name email")
        .populate("assignedTo", "name email")
        .populate("team", "name status")
        .populate("course", "name amount bonusAmount status")
        .sort({ [sortField]: sortOrder })
        .skip(skip)
        .limit(limit)
        .select("-activityLogs -notes")
        .lean(),
      Lead.countDocuments(query),
    ]);

    return { leads, pagination: buildPagination(total, page, limit) };
  }

  // ── Get by ID (full detail with notes + logs) ────────────────────────────────
  async getLeadById(id: string) {
    const lead = await buildPopulatedQuery(id);
    if (!lead)
      throw Object.assign(new Error("Lead not found"), { statusCode: 404 });
    return lead;
  }

  // ── Update ───────────────────────────────────────────────────────────────────
  async updateLead(
    id: string,
    data: Partial<
      ParsedLead & {
        status?: LeadStatus;
        assignedTo?: string | null;
        course?: string | null;
        initialLeadResponse?: string;
        primaryConcern?: string;
        followupStrategy?: string;
        lastFollowupDate?: string | null;
        firstContactTime?: string | null;
        demoScheduled?: boolean | null;
        demoAttended?: boolean | null;
        sellingAmount?: number | null;
        followupStrategyType?: string | null;
        leadReceivedTime?: string | null;
        exactConcern?: string | null;
        comments?: string | null;
      }
    >,
    performedById: string,
  ) {
    const lead = await Lead.findById(id);
    if (!lead)
      throw Object.assign(new Error("Lead not found"), { statusCode: 404 });

    /*
     * An enrolled lead's course (the user, 2026-11-23): one was reopened, put on a cheaper course and closed again —
     * finance never heard, and its Payments card measured the money against the new course's price. It changes with
     * Change course on the enrolment now, which finance approves, and the lead follows.
     */
    if (data.course !== undefined && String(data.course ?? "") !== String(lead.course ?? "")) {
      const { Student } = await import("../models/Student.js");
      if (await Student.exists({ leadId: lead._id })) {
        throw Object.assign(new Error("This lead is enrolled — change its course with Change course; finance approves it."), { statusCode: 409 });
      }
    }

    // Track field changes for the log
    const trackedFields: Array<keyof typeof data> = [
      "name",
      "email",
      "phone",
      "source",
      "course",
      "status",
      "initialLeadResponse",
      "primaryConcern",
      "followupStrategyType",
      "firstContactTime",
      "lastFollowupDate",
      "demoScheduled",
      "demoAttended",
      "sellingAmount",
    ];
    const changes: Record<string, { from: unknown; to: unknown }> = {};

    for (const field of trackedFields) {
      if (data[field] !== undefined) {
        const prev = (lead as unknown as Record<string, unknown>)[field];
        const next = data[field];
        if (String(prev ?? "") !== String(next ?? "")) {
          changes[field] = { from: prev, to: next };
        }
      }
    }

    const prevAssignedTo = lead.assignedTo?.toString() ?? null;

    Object.assign(lead, data);

    // Stamp assignedAt whenever assignedTo is set or changed
    const newAssignee = data.assignedTo ? String(data.assignedTo) : undefined;
    if (newAssignee && newAssignee !== prevAssignedTo) {
      (lead as unknown as Record<string, unknown>).assignedAt = new Date();
    } else if (data.assignedTo === null) {
      (lead as unknown as Record<string, unknown>).assignedAt = null;
    }

    // Stamp closedAt when status enters or leaves a closing group
    if (data.status !== undefined) {
      lead.closedAt = CLOSING_STATUSES.has(data.status) ? new Date() : null;
    }

    const changedFields = Object.keys(changes);
    if (changedFields.length > 0) {
      addLog(
        lead as never,
        "lead_updated",
        `Updated field(s): ${changedFields.join(", ")}`,
        performedById,
        changes,
      );
    }

    await lead.save();

    // If assignedTo changed, notify the new assignee
    const newAssignedTo = data.assignedTo ? String(data.assignedTo) : null;
    if (newAssignedTo && newAssignedTo !== prevAssignedTo) {
      void notifyLeadAssignment(
        newAssignedTo,
        String(lead._id),
        lead.name,
        emitToUser,
      ).catch(() => null);
    }

    return buildPopulatedQuery(id);
  }

  // ── Update Status ────────────────────────────────────────────────────────────
  async updateLeadStatus(
    id: string,
    status: LeadStatus,
    performedById: string,
    lostReason?: string,
    lostNotes?: string,
  ) {
    const lead = await Lead.findById(id);
    if (!lead)
      throw Object.assign(new Error("Lead not found"), { statusCode: 404 });

    const prevStatus = lead.status;
    lead.status = status;
    lead.closedAt = CLOSING_STATUSES.has(status) ? new Date() : null;

    // Cleared when a lead stops being lost: a reason left behind on a lead that
    // has been revived reads as though it were still lost for that reason.
    const rec = lead as unknown as Record<string, unknown>;
    if (status === "lost") {
      rec.lostReason = lostReason ?? null;
      rec.lostNotes = lostNotes?.trim() || null;
    } else {
      rec.lostReason = null;
      rec.lostNotes = null;
    }

    addLog(
      lead as never,
      "status_changed",
      status === "lost" && lostReason
        ? `Status changed from "${prevStatus}" to "lost" — ${lostReason}`
        : `Status changed from "${prevStatus}" to "${status}"`,
      performedById,
      {
        status: { from: prevStatus, to: status },
        ...(status === "lost" && lostReason
          ? { lostReason: { from: null, to: lostReason } }
          : {}),
      },
    );

    await lead.save();
    void emitActivity(lead as never);
    // Notify team leaders of status change
    void notifyTeamLeaders(lead as never, performedById, {
      title: "Lead Status Updated",
      body: `${lead.name}: status changed to "${status}"`,
      tag: `status-${String(lead._id)}`,
      url: `/leads/${String(lead._id)}`,
      data: { type: "status_changed", leadId: String(lead._id) },
    });
    return buildPopulatedQuery(id);
  }

  // ── Assign ───────────────────────────────────────────────────────────────────
  async assignLead(id: string, userId: string, performedById: string) {
    const lead = await Lead.findById(id);
    if (!lead)
      throw Object.assign(new Error("Lead not found"), { statusCode: 404 });

    const user = await User.findById(userId);
    if (!user)
      throw Object.assign(new Error("User not found"), { statusCode: 404 });

    const prevAssignee = lead.assignedTo?.toString() ?? null;
    lead.assignedTo = user._id;
    lead.status = "assigned";
    (lead as unknown as Record<string, unknown>).assignedAt = new Date();

    addLog(
      lead as never,
      "lead_assigned",
      `Lead assigned to ${user.name}`,
      performedById,
      {
        assignedTo: { from: prevAssignee, to: user._id.toString() },
        status: { from: lead.status, to: "assigned" },
      },
    );

    await lead.save();
    void emitActivity(lead as never);
    return buildPopulatedQuery(id);
  }

  // ── Delete ───────────────────────────────────────────────────────────────────
  async deleteLead(id: string) {
    const lead = await Lead.findById(id);
    if (!lead)
      throw Object.assign(new Error("Lead not found"), { statusCode: 404 });
    await Lead.findByIdAndDelete(id);
    return { message: "Lead deleted successfully" };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // Notes
  // ─────────────────────────────────────────────────────────────────────────────

  async addNote(leadId: string, content: string, authorId: string) {
    const lead = await Lead.findById(leadId);
    console.log("passeddd 🔴", lead);
    if (!lead)
      throw Object.assign(new Error("Lead not found"), { statusCode: 404 });
    console.log("passeddd 2 🔴");
    lead.notes.push({
      content,
      author: authorId,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);
    console.log("passeddd 3 🔴");

    addLog(lead as never, "note_added", "A note was added", authorId, {
      note: { from: null, to: content },
    });

    await lead.save();
    void emitActivity(lead as never);
    // Notify team leaders of new note
    void notifyTeamLeaders(lead as never, authorId, {
      title: "Note Added",
      body: `${lead.name}: ${content.length > 80 ? content.slice(0, 80) + "…" : content}`,
      tag: `note-${String(lead._id)}`,
      url: `/leads/${String(lead._id)}`,
      data: { type: "note_added", leadId: String(lead._id) },
    });
    return buildPopulatedQuery(leadId);
  }

  async updateNote(
    leadId: string,
    noteId: string,
    content: string,
    performedById: string,
  ) {
    const lead = await Lead.findById(leadId);
    if (!lead)
      throw Object.assign(new Error("Lead not found"), { statusCode: 404 });

    const note = lead.notes.id(noteId);
    if (!note)
      throw Object.assign(new Error("Note not found"), { statusCode: 404 });

    // Only the note author can edit their note
    if (note.author.toString() !== performedById) {
      throw Object.assign(new Error("Not authorised to edit this note"), {
        statusCode: 403,
      });
    }

    note.content = content;
    (note as unknown as { updatedAt: Date }).updatedAt = new Date();

    addLog(lead as never, "note_updated", "A note was updated", performedById, {
      note: { from: null, to: content },
    });

    await lead.save();
    void emitActivity(lead as never);
    return buildPopulatedQuery(leadId);
  }

  async deleteNote(
    leadId: string,
    noteId: string,
    performedById: string,
    isSuperAdmin = false,
  ) {
    const lead = await Lead.findById(leadId);
    if (!lead)
      throw Object.assign(new Error("Lead not found"), { statusCode: 404 });

    const note = lead.notes.id(noteId);
    if (!note)
      throw Object.assign(new Error("Note not found"), { statusCode: 404 });

    // Only note author or super-admin can delete
    if (!isSuperAdmin && note.author.toString() !== performedById) {
      throw Object.assign(new Error("Not authorised to delete this note"), {
        statusCode: 403,
      });
    }

    note.deleteOne();

    addLog(lead as never, "note_deleted", "A note was deleted", performedById);

    await lead.save();
    return buildPopulatedQuery(leadId);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // User-scoped queries
  // ─────────────────────────────────────────────────────────────────────────────

  async getLeadsByUser(userId: string, filters: LeadFilters) {
    const page = Math.max(1, parseInt(filters.page ?? "1", 10));
    const limit = Math.min(
      300,
      Math.max(1, parseInt(filters.limit ?? "10", 10)),
    );
    const skip = (page - 1) * limit;

    const query: Record<string, unknown> = { assignedTo: userId };
    const statusMatch = buildStatusMatch(filters.status);
    if (statusMatch !== undefined) query.status = statusMatch;
    if (filters.source && filters.source !== "all") {
      // One source, or several joined by commas (2026-11-12) — a lead with any of them.
      const sources = String(filters.source).split(",").map((x) => x.trim()).filter(Boolean);
      query.source = { $in: sources.map((x) => new RegExp(x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")) };
    }
    if (filters.course && filters.course !== "all") query.course = filters.course;

    // Date range matches createdAt OR assignedAt (split date); combined with the
    // optional name/phone search via $and.
    const dateConds = leadDateOrConditions(filters.dateFrom, filters.dateTo);
    const searchConds = filters.search
      ? (() => { const r = new RegExp(filters.search, "i"); return [{ name: r }, { email: r }, { phone: r }]; })()
      : null;
    applyOrGroups(query, dateConds, searchConds);

    const sortField = filters.sortBy ?? "createdAt";
    const sortOrder = filters.sortOrder === "asc" ? 1 : -1;

    const [leads, total] = await Promise.all([
      Lead.find(query)
        .populate("reporter", "name email")
        .populate("assignedTo", "name email")
        .sort({ [sortField]: sortOrder })
        .skip(skip)
        .limit(limit)
        .select("-activityLogs")
        .lean(),
      Lead.countDocuments(query),
    ]);

    return { leads, pagination: buildPagination(total, page, limit) };
  }

  async getUserLeadStats(
    userId: string,
    filters: Pick<LeadFilters, "dateFrom" | "dateTo" | "source" | "course"> = {},
  ): Promise<LeadStats> {
    const statuses: LeadStatus[] = [
      "new",
      "assigned",
      "followup",
      "closed",

      "cnc",
      "callback",
      "lost",
      "mia",
      "repeated",
      "pending_response",
      "not_connected",
      "language_barrier", // 2026-12-14
    ];

    // Base match reflects the same date/source/course filters as the lead table,
    // so the stat cards recompute for the selected range instead of all-time.
    const base: Record<string, unknown> = { assignedTo: userId };
    if (filters.source && filters.source !== "all") {
      // One source, or several joined by commas (2026-11-12) — a lead with any of them.
      const sources = String(filters.source).split(",").map((x) => x.trim()).filter(Boolean);
      base.source = { $in: sources.map((x) => new RegExp(x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")) };
    }
    if (filters.course && filters.course !== "all") base.course = filters.course;
    // Date range matches createdAt OR assignedAt (split date).
    const dateConds = leadDateOrConditions(filters.dateFrom, filters.dateTo);
    if (dateConds) base.$or = dateConds;

    const [total, ...statusCounts] = await Promise.all([
      Lead.countDocuments(base),
      // "closed": only the closes that count in sales (2026-12-25)
      ...statuses.map((s) => Lead.countDocuments({ ...base, status: s, ...(s === "closed" ? COUNTED_LEAD : {}) })),
    ]);

    return {
      total,
      new: statusCounts[0],
      assigned: statusCounts[1],
      followup: statusCounts[2],
      closed: statusCounts[3],
    
      cnc: statusCounts[4],
      callback: statusCounts[5],
      lost: statusCounts[6],
      mia: statusCounts[7],
      repeated: statusCounts[8],
      pending_response: statusCounts[9],
      not_connected: statusCounts[10],
      language_barrier: statusCounts[11],
    };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // Bulk / Auto-assign
  // ─────────────────────────────────────────────────────────────────────────────

  async bulkCreateLeads(leads: ParsedLead[], reporterId: string) {
    const EMAIL_RE = /^\S+@\S+\.\S+$/;

    const leadsWithReporter = leads.map((lead) => {
      // Only keep email if it looks like a real address — "No Email" / blanks
      // would fail the Lead schema regex and cause insertMany to reject the row.
      const email =
        lead.email && EMAIL_RE.test(lead.email.trim())
          ? lead.email.trim().toLowerCase()
          : undefined;

      return {
        ...lead,
        email, // undefined = field omitted from document
        reporter: reporterId,
        // notes must be an ARRAY of sub-documents, not a plain object.
        // Passing an object here caused every row to fail Mongoose validation.
        notes: lead.notes ? [{ content: lead.notes, author: reporterId }] : [],
        activityLogs: [
          {
            action: "lead_created",
            description: "Lead was created via bulk upload",
            performedBy: reporterId,
            createdAt: new Date(),
          },
        ],
      };
    });

    const created = await Lead.insertMany(leadsWithReporter, {
      ordered: false,
    });
    return created;
  }

  async autoAssignLeads(
    leadIds?: string[],
    teamIds?: string[],
    memberOverrides?: Record<string, string[]>,
  ): Promise<AutoAssignResult> {
    // Empty array means "no teams selected → skip auto-assign entirely"
    if (Array.isArray(teamIds) && teamIds.length === 0) {
      return { assigned: 0, results: [] };
    }

    const query =
      leadIds && leadIds.length > 0
        ? { _id: { $in: leadIds } }
        : { status: "new", team: null };

    const leadsToAssign = await Lead.find(query);
    if (leadsToAssign.length === 0) return { assigned: 0, results: [] };

    // If specific team IDs supplied, restrict to those teams only
    const teamFilter =
      teamIds && teamIds.length > 0
        ? { status: "active", _id: { $in: teamIds } }
        : { status: "active" };

    const activeTeams = await Team.find(teamFilter);
    if (activeTeams.length === 0) {
      // When caller specified specific teams but none matched / inactive, skip silently
      if (teamIds && teamIds.length > 0) return { assigned: 0, results: [] };
      throw Object.assign(new Error("No active teams found for assignment"), {
        statusCode: 404,
      });
    }

    // Count THIS MONTH's leads per team — fair monthly balancing (resets each month)
    const assignIstOff = 5.5 * 60 * 60 * 1000;
    const assignNow = new Date(Date.now() + assignIstOff);
    const assignMonthStart = new Date(
      Date.UTC(assignNow.getUTCFullYear(), assignNow.getUTCMonth(), 1) - assignIstOff,
    );

    const teamLeadCounts = await Promise.all(
      activeTeams.map(async (team) => {
        const count = await Lead.countDocuments({
          team: team._id,
          createdAt: { $gte: assignMonthStart },
        });
        return { team, count };
      }),
    );
    teamLeadCounts.sort((a, b) => a.count - b.count);

    // Build assignment list: one team entry per lead using fill-to-equal logic
    // Phase 1 — fill each team below the ceiling (max) up to the ceiling
    // Phase 2 — round-robin any remaining leads
    const n = teamLeadCounts.length;
    const maxLoad = teamLeadCounts[n - 1].count;
    const assignedTeams: (typeof teamLeadCounts)[0][] = [];

    // Phase 1
    for (
      let i = 0;
      i < n - 1 && assignedTeams.length < leadsToAssign.length;
      i++
    ) {
      const gap = maxLoad - teamLeadCounts[i].count;
      const give = Math.min(gap, leadsToAssign.length - assignedTeams.length);
      for (let g = 0; g < give; g++) {
        assignedTeams.push(teamLeadCounts[i]);
        teamLeadCounts[i].count++;
      }
    }

    // Phase 2 — round-robin remainder
    let rr = 0;
    while (assignedTeams.length < leadsToAssign.length) {
      assignedTeams.push(teamLeadCounts[rr % n]);
      teamLeadCounts[rr % n].count++;
      rr++;
    }

    const results: { leadId: string; assignedTo: string }[] = [];
    const updates: Promise<unknown>[] = [];

    for (let i = 0; i < leadsToAssign.length; i++) {
      const { team } = assignedTeams[i];
      const lead = leadsToAssign[i];

      updates.push(
        Lead.findByIdAndUpdate(lead._id, {
          $set: { team: team._id, status: "new" },
          $push: {
            activityLogs: {
              action: "team_assigned",
              description: `Auto-assigned to team "${team.name}"`,
              performedBy: lead.reporter,
              createdAt: new Date(),
            },
          },
        }),
      );

      results.push({
        leadId: lead._id.toString(),
        assignedTo: team._id.toString(),
      });
    }

    await Promise.all(updates);

    // ── Trigger intra-team auto-split for every lead that was just assigned a team
    await Promise.all(
      leadsToAssign.map((lead, i) =>
        autoSplitLead(
          assignedTeams[i].team._id.toString(),
          lead._id.toString(),
          lead.reporter?.toString() ?? "",
          memberOverrides?.[assignedTeams[i].team._id.toString()],
        ),
      ),
    );

    return { assigned: results.length, results };
  }

  // ── Assign Lead to Team ───────────────────────────────────────────────────────
  async assignLeadToTeam(
    leadId: string,
    teamId: string,
    performedById: string,
  ) {
    const lead = await Lead.findById(leadId);
    if (!lead)
      throw Object.assign(new Error("Lead not found"), { statusCode: 404 });

    const team = await Team.findById(teamId);
    if (!team)
      throw Object.assign(new Error("Team not found"), { statusCode: 404 });

    const prevTeamId = lead.team?.toString() ?? null;

    // Clear member assignment when reassigning to a (possibly different) team
    lead.team = team._id;
    (lead as unknown as Record<string, unknown>).assignedTo = null;
    lead.status = "new";

    addLog(
      lead as never,
      "team_assigned",
      `Lead assigned to team "${team.name}"`,
      performedById,
      {
        team: { from: prevTeamId, to: team._id.toString() },
        assignedTo: { from: lead.assignedTo?.toString() ?? null, to: null },
      },
    );

    await lead.save();
    await autoSplitLead(teamId, leadId, performedById);
    return buildPopulatedQuery(leadId);
  }

  // ── Transfer Lead to Another Team ────────────────────────────────────────────
  async transferLeadToTeam(
    leadId: string,
    newTeamId: string,
    performedById: string,
  ) {
    const lead = await Lead.findById(leadId);
    if (!lead)
      throw Object.assign(new Error("Lead not found"), { statusCode: 404 });

    const newTeam = await Team.findById(newTeamId);
    if (!newTeam)
      throw Object.assign(new Error("Target team not found"), {
        statusCode: 404,
      });

    const prevTeamId = lead.team?.toString() ?? null;
    const prevAssigneeId = lead.assignedTo?.toString() ?? null;

    if (prevTeamId === newTeamId)
      throw Object.assign(new Error("Lead is already in this team"), {
        statusCode: 400,
      });

    lead.team = newTeam._id;
    (lead as unknown as Record<string, unknown>).assignedTo = null;
    lead.status = "new";

    addLog(
      lead as never,
      "team_assigned",
      `Lead transferred to team "${newTeam.name}"`,
      performedById,
      {
        team: { from: prevTeamId, to: newTeam._id.toString() },
        assignedTo: { from: prevAssigneeId, to: null },
      },
    );

    await lead.save();
    await autoSplitLead(newTeamId, leadId, performedById);
    return buildPopulatedQuery(leadId);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // Bulk operations
  // ─────────────────────────────────────────────────────────────────────────────

  /** Bulk-update status for multiple leads, adding an activity log to each */
  async bulkUpdateStatus(
    leadIds: string[],
    status: LeadStatus,
    performedById: string,
    lostReason?: string,
    lostNotes?: string,
  ) {
    const leads = await Lead.find({ _id: { $in: leadIds } });
    await Promise.all(
      leads.map(async (lead) => {
        const prev = lead.status;
        if (prev === status) return;
        lead.status = status;

        const rec = lead as unknown as Record<string, unknown>;
        if (status === "lost") {
          rec.lostReason = lostReason ?? null;
          rec.lostNotes = lostNotes?.trim() || null;
        } else {
          rec.lostReason = null;
          rec.lostNotes = null;
        }

        addLog(
          lead as never,
          "status_changed",
          status === "lost" && lostReason
            ? `Status bulk-changed from "${prev}" to "lost" — ${lostReason}`
            : `Status bulk-changed from "${prev}" to "${status}"`,
          performedById,
          {
            status: { from: prev, to: status },
            ...(status === "lost" && lostReason
              ? { lostReason: { from: null, to: lostReason } }
              : {}),
          },
        );
        return lead.save();
      }),
    );
    return { updated: leads.length };
  }

  /** Bulk-delete multiple leads */
  async bulkDelete(leadIds: string[]) {
    const result = await Lead.deleteMany({ _id: { $in: leadIds } });
    return { deleted: result.deletedCount };
  }

  /** Bulk-assign multiple leads to a team (clears member assignment) */
  async bulkAssignToTeam(
    leadIds: string[],
    teamId: string,
    performedById: string,
  ) {
    const team = await Team.findById(teamId);
    if (!team)
      throw Object.assign(new Error("Team not found"), { statusCode: 404 });

    const leads = await Lead.find({ _id: { $in: leadIds } });
    await Promise.all(
      leads.map(async (lead) => {
        const prevTeam = lead.team?.toString() ?? null;
        lead.team = team._id;
        (lead as unknown as Record<string, unknown>).assignedTo = null;
        lead.status = "new";
        addLog(
          lead as never,
          "team_assigned",
          `Bulk-assigned to team "${team.name}"`,
          performedById,
          { team: { from: prevTeam, to: team._id.toString() } },
        );
        return lead.save();
      }),
    );

    // ── Trigger intra-team auto-split for each lead moved to this team
    await Promise.all(
      leads.map((lead) =>
        autoSplitLead(teamId, lead._id.toString(), performedById),
      ),
    );

    return { updated: leads.length };
  }

  // get leads by phonenumber
  async getLeadsByPhoneNumber(phoneNumber: string) {
    if (!phoneNumber)
      throw Object.assign(new Error("Phone number is required"), {
        statusCode: 400,
      });
    const leads = await Lead.findOne({ phone: phoneNumber });
    return leads;
  }
}
