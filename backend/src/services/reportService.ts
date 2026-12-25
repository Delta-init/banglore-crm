import mongoose from "mongoose";
import { Lead } from "../models/Lead.js";
import { Team } from "../models/Team.js";
import { User } from "../models/User.js";
import { COUNTED_LEAD, COUNTED_PAYMENT, COUNTED_STATUS, COUNTED_TOTAL, IS_COUNTED_CLOSE } from "../utils/countedPayments.js";
import { OLD_BOOKS_UNION } from "../utils/oldBooksRevenue.js";
import { OldBooksSale } from "../models/OldBooksSale.js";

const ALL_STATUSES = [
  "new", "assigned", "pending_response", "followup", "closed", "lost",
  "not_connected", "mia", "repeated", "callback", "cnc",
  "language_barrier", // 2026-12-14: closed out like lost / mia / cnc
] as const;

type LeadStatus = (typeof ALL_STATUSES)[number];

interface DateFilter {
  createdAt?: { $gte?: Date; $lte?: Date };
}

export class ReportService {
  // ── Date helpers ────────────────────────────────────────────────────────────

  private buildDateFilter(dateFrom?: string, dateTo?: string): DateFilter {
    if (!dateFrom && !dateTo) return {};
    const f: { $gte?: Date; $lte?: Date } = {};
    if (dateFrom) f.$gte = new Date(dateFrom + "T00:00:00.000Z");
    if (dateTo)   f.$lte = new Date(dateTo   + "T23:59:59.999Z");
    return { createdAt: f };
  }

  // Optional source scope. "other" collapses null/missing/empty source, mirroring
  // the source-analytics bucket so a by-source view lines up with the table.
  private sourceMatch(source?: string): Record<string, unknown> {
    if (!source) return {};
    if (source === "other") return { source: { $in: [null, ""] } };
    return { source };
  }

  // Build per-status $sum expressions for $group stage — "closed" only the closes that count in sales (2026-12-25)
  private statusSumFields() {
    return ALL_STATUSES.reduce<Record<string, unknown>>((acc, s) => {
      acc[s] = { $sum: { $cond: [s === "closed" ? IS_COUNTED_CLOSE : { $eq: ["$status", s] }, 1, 0] } };
      return acc;
    }, {});
  }

  // ── 1. Overview KPIs + status & source distributions ────────────────────────

  async getOverview(dateFrom?: string, dateTo?: string, source?: string) {
    const match = { ...this.buildDateFilter(dateFrom, dateTo), ...this.sourceMatch(source) };

    // Status distribution — a close not counted in sales (2026-12-25) in no "closed" figure, still a lead
    const statusAgg = await Lead.aggregate([
      { $match: match },
      { $group: { _id: COUNTED_STATUS, count: { $sum: 1 } } },
    ]);

    const statusMap: Record<string, number> = {};
    ALL_STATUSES.forEach((s) => (statusMap[s] = 0));
    let total = 0;
    for (const item of statusAgg) {
      statusMap[item._id] = item.count;
      total += item.count;
    }

    // Source distribution
    const sourceAgg = await Lead.aggregate([
      { $match: match },
      { $group: { _id: { $ifNull: ["$source", "other"] }, count: { $sum: 1 } } },
    ]);

    const sourceDist = sourceAgg
      .map((i) => ({ source: (i._id as string) || "other", count: i.count as number }))
      .sort((a, b) => b.count - a.count);

    // Team & user counts
    const [activeTeams, totalTeams, activeUsers] = await Promise.all([
      Team.countDocuments({ status: "active" }),
      Team.countDocuments(),
      User.countDocuments({ status: "active" }),
    ]);

    const conversionRate =
      total > 0 ? +((statusMap.closed / total) * 100).toFixed(1) : 0;

    return {
      summary: {
        total,
        closed: statusMap.closed,
        conversionRate,
        activeTeams,
        totalTeams,
        activeUsers,
      },
      statusDistribution: ALL_STATUSES.map((s) => ({
        status: s,
        count:  statusMap[s],
        pct:    total > 0 ? +((statusMap[s] / total) * 100).toFixed(1) : 0,
      })),
      sourceDistribution: sourceDist,
    };
  }

  // ── 2. Lead timeline (daily / weekly / monthly) ──────────────────────────────

  async getTimeline(
    period: "daily" | "weekly" | "monthly",
    dateFrom?: string,
    dateTo?: string,
    source?: string,
  ) {
    const match = { ...this.buildDateFilter(dateFrom, dateTo), ...this.sourceMatch(source) };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let groupId: any;
    if (period === "daily") {
      groupId = { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } };
    } else if (period === "weekly") {
      groupId = {
        year: { $isoWeekYear: "$createdAt" },
        week: { $isoWeek: "$createdAt" },
      };
    } else {
      groupId = {
        year:  { $year:  "$createdAt" },
        month: { $month: "$createdAt" },
      };
    }

    const agg = await Lead.aggregate([
      { $match: match },
      {
        $group: {
          _id:   groupId,
          total: { $sum: 1 },
          ...this.statusSumFields(),
        },
      },
      { $sort: { _id: 1 } },
    ]);

    const MONTHS = ["","Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

    return agg.map((item) => {
      let label: string;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const id = item._id as any;

      if (typeof id === "string") {
        label = id; // YYYY-MM-DD
      } else if (id?.week !== undefined) {
        label = `W${id.week} '${String(id.year).slice(2)}`;
      } else {
        label = `${MONTHS[id.month]} '${String(id.year).slice(2)}`;
      }

      const row: Record<string, number | string> = { label, total: item.total as number };
      ALL_STATUSES.forEach((s) => { row[s] = item[s] as number ?? 0; });
      return row;
    });
  }

  // ── 3. User rankings ─────────────────────────────────────────────────────────

  async getUserRankings(dateFrom?: string, dateTo?: string, limit = 20, source?: string) {
    const match = { ...this.buildDateFilter(dateFrom, dateTo), ...this.sourceMatch(source) };

    const agg = await Lead.aggregate([
      { $match: { ...match, assignedTo: { $exists: true, $ne: null } } },
      // Lookup course to get course fee for pending calculation
      {
        $lookup: {
          from:         "courses",
          localField:   "course",
          foreignField: "_id",
          as:           "courseInfo",
        },
      },
      {
        $group: {
          _id:           "$assignedTo",
          total:         { $sum: 1 },
          revenue:       { $sum: COUNTED_TOTAL },
          courseRevenue: {
            $sum: {
              $cond: [
                // A close not counted in sales (2026-12-25) owes nothing here either: its money counts nowhere.
                { $and: [{ $gt: [{ $size: { $ifNull: ["$courseInfo", []] } }, 0] }, { $eq: [{ $ifNull: ["$notCountedInSales.at", null] }, null] }] },
                { $arrayElemAt: ["$courseInfo.amount", 0] },
                0,
              ],
            },
          },
          ...this.statusSumFields(),
        },
      },
      {
        $addFields: {
          pendingAmount: { $max: [0, { $subtract: ["$courseRevenue", "$revenue"] }] },
        },
      },
      { $sort: { closed: -1, total: -1 } },
      { $limit: limit },
      {
        $lookup: {
          from:         "users",
          localField:   "_id",
          foreignField: "_id",
          as:           "user",
        },
      },
      { $unwind: { path: "$user", preserveNullAndEmptyArrays: false } },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      {
        $project: {
          userId:        "$_id",
          name:          "$user.name",
          email:         "$user.email",
          designation:   "$user.designation",
          total:         1,
          revenue:       1,
          pendingAmount: 1,
          new: 1, assigned: 1, pending_response: 1, followup: 1,
          lost: 1, not_connected: 1, mia: 1, repeated: 1, callback: 1, cnc: 1, language_barrier: 1, closed: 1,
          conversionRate: {
            $cond: [
              { $gt: ["$total", 0] },
              { $round: [{ $multiply: [{ $divide: ["$closed", "$total"] }, 100] }, 1] },
              0,
            ],
          },
        } as Record<string, unknown>,
      },
    ]);

    return agg.map((item, i) => ({ ...item, rank: i + 1 }));
  }

  // ── 4. Team rankings ─────────────────────────────────────────────────────────

  async getTeamRankings(dateFrom?: string, dateTo?: string) {
    const match = this.buildDateFilter(dateFrom, dateTo);

    // This-month window for the thisMonth field (always current month, regardless of date filter)
    const rankIstOff = 5.5 * 60 * 60 * 1000;
    const rankNow = new Date(Date.now() + rankIstOff);
    const rankMonthStart = new Date(Date.UTC(rankNow.getUTCFullYear(), rankNow.getUTCMonth(), 1) - rankIstOff);

    const agg = await Lead.aggregate([
      { $match: { ...match, team: { $exists: true, $ne: null } } },
      {
        $group: {
          _id:           "$team",
          total:         { $sum: 1 },
          // Sum all payments[].amount across every lead in this team
          totalPayments: { $sum: COUNTED_TOTAL },
          ...this.statusSumFields(),
        },
      },
      // Rank by highest total payments collected
      { $sort: { totalPayments: -1, total: -1 } },
      {
        $lookup: {
          from:         "teams",
          localField:   "_id",
          foreignField: "_id",
          as:           "team",
        },
      },
      { $unwind: { path: "$team", preserveNullAndEmptyArrays: false } },
      {
        $project: {
          teamId:        "$_id",
          name:          "$team.name",
          description:   "$team.description",
          memberCount:   { $size: { $ifNull: ["$team.members", []] } },
          total:         1,
          totalPayments: 1,
          new: 1, assigned: 1, pending_response: 1, followup: 1,
          lost: 1, not_connected: 1, mia: 1, repeated: 1, callback: 1, cnc: 1, language_barrier: 1, closed: 1,
          conversionRate: {
            $cond: [
              { $gt: ["$total", 0] },
              { $round: [{ $multiply: [{ $divide: ["$closed", "$total"] }, 100] }, 1] },
              0,
            ],
          },
        } as Record<string, unknown>,
      },
    ]);

    // Enrich each team with this month's lead count
    const enriched = await Promise.all(
      agg.map(async (item, i) => {
        const thisMonth = await Lead.countDocuments({
          team: item.teamId,
          createdAt: { $gte: rankMonthStart },
        });
        return { ...item, rank: i + 1, thisMonth };
      }),
    );
    return enriched;
  }

  // ── 5. Team lead split over time ─────────────────────────────────────────────

  async getTeamSplit(
    period: "daily" | "weekly" | "monthly" | "yearly",
    dateFrom?: string,
    dateTo?: string,
  ) {
    const match = this.buildDateFilter(dateFrom, dateTo);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let bucketId: any;
    if (period === "daily") {
      bucketId = { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } };
    } else if (period === "weekly") {
      bucketId = { year: { $isoWeekYear: "$createdAt" }, week: { $isoWeek: "$createdAt" } };
    } else if (period === "monthly") {
      bucketId = { year: { $year: "$createdAt" }, month: { $month: "$createdAt" } };
    } else {
      bucketId = { year: { $year: "$createdAt" } };
    }

    // Aggregate: per (time-bucket, team) → count + status breakdown
    const agg = await Lead.aggregate([
      { $match: match },
      {
        $group: {
          _id:   { bucket: bucketId, team: "$team" },
          count: { $sum: 1 },
          ...this.statusSumFields(),
        },
      },
      { $sort: { "_id.bucket": 1 } },
      {
        $lookup: {
          from:         "teams",
          localField:   "_id.team",
          foreignField: "_id",
          as:           "teamInfo",
        },
      },
      { $unwind: { path: "$teamInfo", preserveNullAndEmptyArrays: true } },
      {
        $project: {
          bucket:   "$_id.bucket",
          teamId:   "$_id.team",
          teamName: { $ifNull: ["$teamInfo.name", "Unassigned"] },
          count:    1,
          new: 1, assigned: 1, pending_response: 1, followup: 1,
          lost: 1, not_connected: 1, mia: 1, repeated: 1, callback: 1, cnc: 1, language_barrier: 1, closed: 1,
        } as Record<string, unknown>,
      },
    ]);

    // Collect all unique team names (for chart series)
    const teamSet = new Map<string, string>(); // teamId → teamName
    for (const row of agg) {
      const tid = row.teamId ? String(row.teamId) : "unassigned";
      teamSet.set(tid, row.teamName as string);
    }

    // Build per-bucket totals
    const MONTHS = ["","Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bucketMap = new Map<string, Record<string, any>>();

    for (const row of agg) {
      // Determine label from bucket
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b = row.bucket as any;
      let label: string;
      if (typeof b === "string") {
        label = b;
      } else if (b?.week !== undefined) {
        label = `W${b.week} '${String(b.year).slice(2)}`;
      } else if (b?.month !== undefined) {
        label = `${MONTHS[b.month as number]} '${String(b.year).slice(2)}`;
      } else {
        label = String(b?.year ?? "—");
      }

      if (!bucketMap.has(label)) {
        bucketMap.set(label, { label, total: 0 });
      }

      const bucket = bucketMap.get(label)!;
      const tid    = row.teamId ? String(row.teamId) : "unassigned";
      const tname  = row.teamName as string;

      bucket[tname] = (bucket[tname] ?? 0) + (row.count as number);
      bucket.total  = (bucket.total  ?? 0) + (row.count as number);

      // also accumulate status breakdown per team
      const statusKey = `${tname}__status`;
      if (!bucket[statusKey]) {
        bucket[statusKey] = { new: 0, assigned: 0, pending_response: 0, followup: 0, closed: 0, lost: 0, not_connected: 0, mia: 0, repeated: 0, callback: 0, cnc: 0, language_barrier: 0 };
      }
      ALL_STATUSES.forEach((s) => {
        bucket[statusKey][s] = (bucket[statusKey][s] ?? 0) + ((row[s] as number) ?? 0);
      });
    }

    // Team summary totals (across all periods)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const teamTotals = new Map<string, Record<string, any>>();
    for (const row of agg) {
      const tname = row.teamName as string;
      if (!teamTotals.has(tname)) {
        teamTotals.set(tname, { teamName: tname, total: 0, closed: 0, ...Object.fromEntries(ALL_STATUSES.map((s) => [s, 0])) });
      }
      const t = teamTotals.get(tname)!;
      t.total += row.count as number;
      ALL_STATUSES.forEach((s) => { t[s] += (row[s] as number) ?? 0; });
    }

    const teams = Array.from(teamSet.values());
    const timeline = Array.from(bucketMap.values());
    const summary  = Array.from(teamTotals.values()).sort((a, b) => b.total - a.total).map((t, i) => ({
      ...t,
      rank: i + 1,
      conversionRate: t.total > 0 ? +((t.closed / t.total) * 100).toFixed(1) : 0,
    }));

    return { teams, timeline, summary };
  }

  // ── Revenue helpers ──────────────────────────────────────────────────────────

  /** Build a match filter on payments.paidAt (used after $unwind: "$payments") */
  private buildPaymentDateFilter(dateFrom?: string, dateTo?: string): Record<string, unknown> {
    if (!dateFrom && !dateTo) return {};
    const f: { $gte?: Date; $lte?: Date } = {};
    if (dateFrom) f.$gte = new Date(dateFrom + "T00:00:00.000Z");
    if (dateTo)   f.$lte = new Date(dateTo   + "T23:59:59.999Z");
    return { "payments.paidAt": f };
  }

  // ── 6. Revenue overview ───────────────────────────────────────────────────────

  /**
   * Finance's old books in the range (2026-11-25, services/oldBooks.ts): each payment counted for its salesperson
   * here (in rupees), with the invoice, the client and the course — the Reports page's "Old books collected" card.
   * Already inside every revenue figure (OLD_BOOKS_UNION); this only lists them.
   */
  async getOldBooks(dateFrom?: string, dateTo?: string) {
    const paymentMatch = this.buildPaymentDateFilter(dateFrom, dateTo);
    const rows = await OldBooksSale.aggregate<{ invoiceNumber: string; customerName: string; course: string; userId: unknown; name?: string; amount: number; aed: number; paidAt: Date; paidInFull: boolean }>([
      { $match: { assignedTo: { $ne: null }, "payments.0": { $exists: true } } },
      { $unwind: "$payments" },
      { $match: paymentMatch },
      { $lookup: { from: "users", localField: "assignedTo", foreignField: "_id", as: "u", pipeline: [{ $project: { name: 1 } }] } },
      {
        $project: {
          _id: 0, invoiceNumber: 1, customerName: 1, course: 1, userId: "$assignedTo", name: { $first: "$u.name" },
          amount: "$payments.amount", aed: "$payments.aed", paidAt: "$payments.paidAt", paidInFull: { $ne: ["$paidInFullAt", null] },
        },
      },
      { $sort: { paidAt: -1 } },
    ]);
    const total = Math.round(rows.reduce((s, r) => s + (r.amount ?? 0), 0) * 100) / 100;
    const totalAed = Math.round(rows.reduce((s, r) => s + (r.aed ?? 0), 0) * 100) / 100;
    return { total, totalAed, currency: "INR", count: rows.length, rows: rows.map((r) => ({ ...r, userId: String(r.userId), name: r.name ?? "Unknown user" })) };
  }

  async getRevenueOverview(dateFrom?: string, dateTo?: string) {
    const paymentMatch = this.buildPaymentDateFilter(dateFrom, dateTo);
    const leadMatch    = this.buildDateFilter(dateFrom, dateTo);

    const [summaryAgg, teamAgg, agentAgg, pendingAgg, overpaidAgg] = await Promise.all([
      // ── total revenue / payment count / paying leads
      Lead.aggregate([
        ...OLD_BOOKS_UNION,   // finance's old books, as leads of their salesperson (utils/oldBooksRevenue.ts)
        { $unwind: "$payments" },
        { $match: COUNTED_PAYMENT },
        { $match: paymentMatch },
        {
          $group: {
            _id:          null,
            totalRevenue: { $sum: "$payments.amount" },
            paymentCount: { $sum: 1 },
            leadIds:      { $addToSet: "$_id" },
          },
        },
      ]),

      // ── top teams by revenue
      Lead.aggregate([
        ...OLD_BOOKS_UNION,   // finance's old books, as leads of their salesperson (utils/oldBooksRevenue.ts)
        { $unwind: "$payments" },
        { $match: COUNTED_PAYMENT },
        { $match: paymentMatch },
        {
          $group: {
            _id:          "$team",
            revenue:      { $sum: "$payments.amount" },
            paymentCount: { $sum: 1 },
          },
        },
        { $sort: { revenue: -1 } },
        { $limit: 10 },
        {
          $lookup: {
            from: "teams", localField: "_id", foreignField: "_id", as: "teamInfo",
          },
        },
        { $unwind: { path: "$teamInfo", preserveNullAndEmptyArrays: true } },
        {
          $project: {
            teamId:       "$_id",
            name:         { $ifNull: ["$teamInfo.name", "Unassigned"] },
            revenue:      1,
            paymentCount: 1,
          },
        },
      ]),

      // ── top agents by revenue (attributed to lead's assignedTo)
      Lead.aggregate([
        ...OLD_BOOKS_UNION,   // finance's old books, as leads of their salesperson (utils/oldBooksRevenue.ts)
        { $unwind: "$payments" },
        { $match: COUNTED_PAYMENT },
        { $match: paymentMatch },
        {
          $group: {
            _id:          "$assignedTo",
            revenue:      { $sum: "$payments.amount" },
            paymentCount: { $sum: 1 },
          },
        },
        { $sort: { revenue: -1 } },
        { $limit: 15 },
        {
          $lookup: {
            from: "users", localField: "_id", foreignField: "_id", as: "userInfo",
          },
        },
        { $unwind: { path: "$userInfo", preserveNullAndEmptyArrays: false } },
        {
          $project: {
            userId:       "$_id",
            name:         "$userInfo.name",
            email:        "$userInfo.email",
            designation:  "$userInfo.designation",
            revenue:      1,
            paymentCount: 1,
          },
        },
      ]),

      // ── total pending (sellingAmount ?? course.amount − payments received); a close not counted in sales
      //    (2026-12-25) left out, as its payments are
      Lead.aggregate([
        { $match: { ...leadMatch, ...COUNTED_LEAD } },
        { $lookup: { from: "courses", localField: "course", foreignField: "_id", as: "courseInfo" } },
        {
          $addFields: {
            effectiveAmount: {
              $ifNull: ["$sellingAmount", { $arrayElemAt: ["$courseInfo.amount", 0] }],
            },
          },
        },
        { $match: { effectiveAmount: { $ne: null } } },
        {
          $group: {
            _id:                  null,
            totalEffectiveAmount: { $sum: "$effectiveAmount" },
            totalPaid:            { $sum: COUNTED_TOTAL },
          },
        },
        {
          $project: {
            totalPending: { $max: [0, { $subtract: ["$totalEffectiveAmount", "$totalPaid"] }] },
          },
        },
      ]),

      // ── overpaid leads (sellingAmount set AND totalPaid > sellingAmount)
      Lead.aggregate([
        { $match: { ...leadMatch, ...COUNTED_LEAD, sellingAmount: { $exists: true, $ne: null } } },
        { $addFields: { totalPaidCalc: COUNTED_TOTAL } },
        { $match: { $expr: { $gt: ["$totalPaidCalc", "$sellingAmount"] } } },
        {
          $group: {
            _id:           null,
            overpaidCount: { $sum: 1 },
            overpaidTotal: { $sum: { $subtract: ["$totalPaidCalc", "$sellingAmount"] } },
          },
        },
      ]),
    ]);

    const summary        = summaryAgg[0] ?? { totalRevenue: 0, paymentCount: 0, leadIds: [] };
    const totalRevenue   = summary.totalRevenue   as number ?? 0;
    const paymentCount   = summary.paymentCount   as number ?? 0;
    const payingLeadCount = (summary.leadIds as unknown[])?.length ?? 0;
    const avgRevenuePerLead = payingLeadCount > 0
      ? +((totalRevenue / payingLeadCount).toFixed(2))
      : 0;
    const totalPending   = (pendingAgg[0]?.totalPending as number) ?? 0;
    const overpaidCount  = (overpaidAgg[0]?.overpaidCount as number) ?? 0;
    const overpaidTotal  = (overpaidAgg[0]?.overpaidTotal as number) ?? 0;

    const topTeam  = teamAgg[0]  ? { name: teamAgg[0].name  as string, revenue: teamAgg[0].revenue  as number } : null;
    const topAgent = agentAgg[0] ? { name: agentAgg[0].name as string, revenue: agentAgg[0].revenue as number, designation: agentAgg[0].designation as string | undefined } : null;

    return {
      totalRevenue,
      totalPending,
      overpaidCount,
      overpaidTotal,
      payingLeadCount,
      paymentCount,
      avgRevenuePerLead,
      topTeam,
      topAgent,
      teamBreakdown:  teamAgg.map((t, i)  => ({ ...t, rank: i + 1 })),
      agentBreakdown: agentAgg.map((a, i) => ({ ...a, rank: i + 1 })),
    };
  }

  // ── 7. Revenue timeline (per team, per time bucket) ───────────────────────────

  async getRevenueTimeline(
    period: "daily" | "weekly" | "monthly" | "yearly",
    dateFrom?: string,
    dateTo?: string,
  ) {
    const paymentMatch = this.buildPaymentDateFilter(dateFrom, dateTo);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let bucketId: any;
    if (period === "daily") {
      bucketId = { $dateToString: { format: "%Y-%m-%d", date: "$payments.paidAt" } };
    } else if (period === "weekly") {
      bucketId = { year: { $isoWeekYear: "$payments.paidAt" }, week: { $isoWeek: "$payments.paidAt" } };
    } else if (period === "monthly") {
      bucketId = { year: { $year: "$payments.paidAt" }, month: { $month: "$payments.paidAt" } };
    } else {
      bucketId = { year: { $year: "$payments.paidAt" } };
    }

    const agg = await Lead.aggregate([
      ...OLD_BOOKS_UNION,   // finance's old books, as leads of their salesperson (utils/oldBooksRevenue.ts)
      { $unwind: "$payments" },
      { $match: COUNTED_PAYMENT },
      { $match: paymentMatch },
      {
        $group: {
          _id:     { bucket: bucketId, team: "$team" },
          revenue: { $sum: "$payments.amount" },
        },
      },
      { $sort: { "_id.bucket": 1 } },
      {
        $lookup: {
          from: "teams", localField: "_id.team", foreignField: "_id", as: "teamInfo",
        },
      },
      { $unwind: { path: "$teamInfo", preserveNullAndEmptyArrays: true } },
      {
        $project: {
          bucket:   "$_id.bucket",
          teamName: { $ifNull: ["$teamInfo.name", "Unassigned"] },
          revenue:  1,
        },
      },
    ]);

    const MONTHS = ["","Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
    const teamSet   = new Set<string>();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bucketMap = new Map<string, Record<string, any>>();

    for (const row of agg) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b = row.bucket as any;
      let label: string;
      if (typeof b === "string") {
        label = b;
      } else if (b?.week !== undefined) {
        label = `W${b.week as number} '${String(b.year as number).slice(2)}`;
      } else if (b?.month !== undefined) {
        label = `${MONTHS[b.month as number]} '${String(b.year as number).slice(2)}`;
      } else {
        label = String(b?.year ?? "—");
      }

      const teamName = row.teamName as string;
      teamSet.add(teamName);

      if (!bucketMap.has(label)) bucketMap.set(label, { label, total: 0 });
      const bucket = bucketMap.get(label)!;
      bucket[teamName] = ((bucket[teamName] as number) ?? 0) + (row.revenue as number);
      bucket.total     = ((bucket.total    as number) ?? 0) + (row.revenue as number);
    }

    return {
      teams:    Array.from(teamSet),
      timeline: Array.from(bucketMap.values()),
    };
  }

  // ── 8. Revenue teams with member breakdown ───────────────────────────────────

  async getRevenueTeams(dateFrom?: string, dateTo?: string) {
    const paymentMatch = this.buildPaymentDateFilter(dateFrom, dateTo);

    const [agg, pendingTeamAgg, pendingMemberAgg] = await Promise.all([
      // ── existing: revenue by team × member (payment-filtered)
      Lead.aggregate([
        ...OLD_BOOKS_UNION,   // finance's old books, as leads of their salesperson (utils/oldBooksRevenue.ts)
        { $unwind: "$payments" },
        { $match: COUNTED_PAYMENT },
        { $match: paymentMatch },
        {
          $group: {
            _id:          { team: "$team", member: "$assignedTo" },
            revenue:      { $sum: "$payments.amount" },
            paymentCount: { $sum: 1 },
            leadIds:      { $addToSet: "$_id" },
          },
        },
        {
          $lookup: {
            from: "users", localField: "_id.member", foreignField: "_id", as: "userInfo",
          },
        },
        { $unwind: { path: "$userInfo", preserveNullAndEmptyArrays: true } },
        {
          $group: {
            _id:              "$_id.team",
            teamRevenue:      { $sum: "$revenue" },
            teamPaymentCount: { $sum: "$paymentCount" },
            teamLeadCount:    { $sum: { $size: "$leadIds" } },
            members: {
              $push: {
                userId:       "$_id.member",
                name:         { $ifNull: ["$userInfo.name", "Unassigned"] },
                designation:  "$userInfo.designation",
                revenue:      "$revenue",
                paymentCount: "$paymentCount",
                leadCount:    { $size: "$leadIds" },
              },
            },
          },
        },
        { $sort: { teamRevenue: -1 } },
        {
          $lookup: {
            from: "teams", localField: "_id", foreignField: "_id", as: "teamInfo",
          },
        },
        { $unwind: { path: "$teamInfo", preserveNullAndEmptyArrays: true } },
        {
          $project: {
            teamId:       "$_id",
            name:         { $ifNull: ["$teamInfo.name", "Unassigned"] },
            revenue:      "$teamRevenue",
            paymentCount: "$teamPaymentCount",
            leadCount:    "$teamLeadCount",
            members:      1,
          },
        },
      ]),

      // ── pending per team (sellingAmount ?? course.amount − payments); not a close left out of sales (2026-12-25)
      Lead.aggregate([
        { $match: { team: { $exists: true, $ne: null }, ...COUNTED_LEAD } },
        { $lookup: { from: "courses", localField: "course", foreignField: "_id", as: "courseInfo" } },
        {
          $addFields: {
            effectiveAmount: {
              $ifNull: ["$sellingAmount", { $arrayElemAt: ["$courseInfo.amount", 0] }],
            },
          },
        },
        { $match: { effectiveAmount: { $ne: null } } },
        {
          $group: {
            _id:                  "$team",
            totalEffectiveAmount: { $sum: "$effectiveAmount" },
            totalPaid:            { $sum: COUNTED_TOTAL },
          },
        },
        {
          $project: {
            pendingAmount: { $max: [0, { $subtract: ["$totalEffectiveAmount", "$totalPaid"] }] },
          },
        },
      ]),

      // ── pending per (team × member)
      Lead.aggregate([
        { $match: { team: { $exists: true, $ne: null }, assignedTo: { $exists: true, $ne: null }, ...COUNTED_LEAD } },
        { $lookup: { from: "courses", localField: "course", foreignField: "_id", as: "courseInfo" } },
        {
          $addFields: {
            effectiveAmount: {
              $ifNull: ["$sellingAmount", { $arrayElemAt: ["$courseInfo.amount", 0] }],
            },
          },
        },
        { $match: { effectiveAmount: { $ne: null } } },
        {
          $group: {
            _id:                  { team: "$team", member: "$assignedTo" },
            totalEffectiveAmount: { $sum: "$effectiveAmount" },
            totalPaid:            { $sum: COUNTED_TOTAL },
          },
        },
        {
          $project: {
            pendingAmount: { $max: [0, { $subtract: ["$totalEffectiveAmount", "$totalPaid"] }] },
          },
        },
      ]),
    ]);

    // Build lookup maps
    const pendingByTeam   = new Map(pendingTeamAgg.map((r) => [String(r._id), r.pendingAmount as number]));
    const pendingByMember = new Map(
      pendingMemberAgg.map((r) => [
        `${String((r._id as { team: unknown; member: unknown }).team)}__${String((r._id as { team: unknown; member: unknown }).member)}`,
        r.pendingAmount as number,
      ]),
    );

    // Sort members desc + add pct + pending
    return agg.map((team, i) => {
      const teamPending = pendingByTeam.get(String(team.teamId)) ?? 0;
      return {
        ...team,
        rank:          i + 1,
        pendingAmount: teamPending,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        members: (team.members as any[])
          .sort((a, b) => (b.revenue as number) - (a.revenue as number))
          .map((m) => ({
            ...m,
            pendingAmount: pendingByMember.get(`${String(team.teamId)}__${String(m.userId)}`) ?? 0,
            pct: (team.revenue as number) > 0
              ? +(((m.revenue as number) / (team.revenue as number)) * 100).toFixed(1)
              : 0,
          })),
      };
    });
  }

  // ── 9. Team-scoped revenue overview (KPIs + member breakdown) ────────────────

  async getTeamRevenue(teamId: string, dateFrom?: string, dateTo?: string) {
    const teamOid      = new mongoose.Types.ObjectId(teamId);
    const paymentMatch = this.buildPaymentDateFilter(dateFrom, dateTo);
    const teamFilter   = { team: teamOid };

    const [summaryAgg, memberAgg, pendingAgg, pendingMemberAgg] = await Promise.all([
      Lead.aggregate([
        ...OLD_BOOKS_UNION,   // finance's old books, as leads of their salesperson (utils/oldBooksRevenue.ts)
        { $match: teamFilter },
        { $unwind: "$payments" },
        { $match: COUNTED_PAYMENT },
        { $match: paymentMatch },
        {
          $group: {
            _id:          null,
            totalRevenue: { $sum: "$payments.amount" },
            paymentCount: { $sum: 1 },
            leadIds:      { $addToSet: "$_id" },
          },
        },
      ]),

      Lead.aggregate([
        ...OLD_BOOKS_UNION,   // finance's old books, as leads of their salesperson (utils/oldBooksRevenue.ts)
        { $match: teamFilter },
        { $unwind: "$payments" },
        { $match: COUNTED_PAYMENT },
        { $match: paymentMatch },
        {
          $group: {
            _id:          "$assignedTo",
            revenue:      { $sum: "$payments.amount" },
            paymentCount: { $sum: 1 },
            leadIds:      { $addToSet: "$_id" },
          },
        },
        { $sort: { revenue: -1 } },
        {
          $lookup: {
            from: "users", localField: "_id", foreignField: "_id", as: "userInfo",
          },
        },
        { $unwind: { path: "$userInfo", preserveNullAndEmptyArrays: true } },
        {
          $project: {
            userId:       "$_id",
            name:         { $ifNull: ["$userInfo.name", "Unassigned"] },
            designation:  "$userInfo.designation",
            revenue:      1,
            paymentCount: 1,
            leadCount:    { $size: "$leadIds" },
          },
        },
      ]),

      // ── team-level pending (sellingAmount ?? course.amount − payments); not a close left out of sales (2026-12-25)
      Lead.aggregate([
        { $match: { ...teamFilter, ...COUNTED_LEAD } },
        { $lookup: { from: "courses", localField: "course", foreignField: "_id", as: "courseInfo" } },
        {
          $addFields: {
            effectiveAmount: {
              $ifNull: ["$sellingAmount", { $arrayElemAt: ["$courseInfo.amount", 0] }],
            },
          },
        },
        { $match: { effectiveAmount: { $ne: null } } },
        {
          $group: {
            _id:                  null,
            totalEffectiveAmount: { $sum: "$effectiveAmount" },
            totalPaid:            { $sum: COUNTED_TOTAL },
          },
        },
        {
          $project: {
            totalPending: { $max: [0, { $subtract: ["$totalEffectiveAmount", "$totalPaid"] }] },
          },
        },
      ]),

      // ── per-member pending
      Lead.aggregate([
        { $match: { ...teamFilter, assignedTo: { $exists: true, $ne: null }, ...COUNTED_LEAD } },
        { $lookup: { from: "courses", localField: "course", foreignField: "_id", as: "courseInfo" } },
        {
          $addFields: {
            effectiveAmount: {
              $ifNull: ["$sellingAmount", { $arrayElemAt: ["$courseInfo.amount", 0] }],
            },
          },
        },
        { $match: { effectiveAmount: { $ne: null } } },
        {
          $group: {
            _id:                  "$assignedTo",
            totalEffectiveAmount: { $sum: "$effectiveAmount" },
            totalPaid:            { $sum: COUNTED_TOTAL },
          },
        },
        {
          $project: {
            pendingAmount: { $max: [0, { $subtract: ["$totalEffectiveAmount", "$totalPaid"] }] },
          },
        },
      ]),
    ]);

    const summary         = summaryAgg[0] ?? { totalRevenue: 0, paymentCount: 0, leadIds: [] };
    const totalRevenue    = summary.totalRevenue   as number ?? 0;
    const paymentCount    = summary.paymentCount   as number ?? 0;
    const payingLeadCount = (summary.leadIds as unknown[])?.length ?? 0;
    const avgRevenuePerLead = payingLeadCount > 0
      ? +((totalRevenue / payingLeadCount).toFixed(2))
      : 0;
    const totalPending = (pendingAgg[0]?.totalPending as number) ?? 0;

    const pendingByMember = new Map(
      pendingMemberAgg.map((r) => [String(r._id), r.pendingAmount as number]),
    );

    const topMember = memberAgg[0]
      ? { name: memberAgg[0].name as string, revenue: memberAgg[0].revenue as number, designation: memberAgg[0].designation as string | undefined }
      : null;

    return {
      totalRevenue,
      totalPending,
      payingLeadCount,
      paymentCount,
      avgRevenuePerLead,
      topMember,
      memberBreakdown: memberAgg.map((m, i) => ({
        ...m,
        rank:          i + 1,
        pendingAmount: pendingByMember.get(String(m.userId)) ?? 0,
        pct: totalRevenue > 0
          ? +(((m.revenue as number) / totalRevenue) * 100).toFixed(1)
          : 0,
      })),
    };
  }

  // ── 10. Team-scoped revenue timeline (by member, per time bucket) ─────────────

  async getTeamRevenueTimeline(
    teamId: string,
    period: "daily" | "weekly" | "monthly" | "yearly",
    dateFrom?: string,
    dateTo?: string,
  ) {
    const teamOid      = new mongoose.Types.ObjectId(teamId);
    const paymentMatch = this.buildPaymentDateFilter(dateFrom, dateTo);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let bucketId: any;
    if (period === "daily") {
      bucketId = { $dateToString: { format: "%Y-%m-%d", date: "$payments.paidAt" } };
    } else if (period === "weekly") {
      bucketId = { year: { $isoWeekYear: "$payments.paidAt" }, week: { $isoWeek: "$payments.paidAt" } };
    } else if (period === "monthly") {
      bucketId = { year: { $year: "$payments.paidAt" }, month: { $month: "$payments.paidAt" } };
    } else {
      bucketId = { year: { $year: "$payments.paidAt" } };
    }

    const agg = await Lead.aggregate([
      ...OLD_BOOKS_UNION,   // finance's old books, as leads of their salesperson (utils/oldBooksRevenue.ts)
      { $match: { team: teamOid } },
      { $unwind: "$payments" },
      { $match: COUNTED_PAYMENT },
      { $match: paymentMatch },
      {
        $group: {
          _id:     { bucket: bucketId, member: "$assignedTo" },
          revenue: { $sum: "$payments.amount" },
        },
      },
      { $sort: { "_id.bucket": 1 } },
      {
        $lookup: {
          from: "users", localField: "_id.member", foreignField: "_id", as: "userInfo",
        },
      },
      { $unwind: { path: "$userInfo", preserveNullAndEmptyArrays: true } },
      {
        $project: {
          bucket:     "$_id.bucket",
          memberName: { $ifNull: ["$userInfo.name", "Unassigned"] },
          revenue:    1,
        },
      },
    ]);

    const MONTHS = ["","Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
    const memberSet = new Set<string>();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bucketMap = new Map<string, Record<string, any>>();

    for (const row of agg) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b = row.bucket as any;
      let label: string;
      if (typeof b === "string") {
        label = b;
      } else if (b?.week !== undefined) {
        label = `W${b.week as number} '${String(b.year as number).slice(2)}`;
      } else if (b?.month !== undefined) {
        label = `${MONTHS[b.month as number]} '${String(b.year as number).slice(2)}`;
      } else {
        label = String(b?.year ?? "—");
      }

      const memberName = row.memberName as string;
      memberSet.add(memberName);

      if (!bucketMap.has(label)) bucketMap.set(label, { label, total: 0 });
      const bucket = bucketMap.get(label)!;
      bucket[memberName] = ((bucket[memberName] as number) ?? 0) + (row.revenue as number);
      bucket.total       = ((bucket.total       as number) ?? 0) + (row.revenue as number);
    }

    return {
      members:  Array.from(memberSet),
      timeline: Array.from(bucketMap.values()),
    };
  }

  // ── 11. Source analytics (per source: status breakdown + revenue) ─────────────

  async getSourceAnalytics(dateFrom?: string, dateTo?: string, teamId?: string) {
    const match: Record<string, unknown> = {
      ...this.buildDateFilter(dateFrom, dateTo),
    };
    if (teamId) {
      match.team = new mongoose.Types.ObjectId(teamId);
    }

    const agg = await Lead.aggregate([
      { $match: match },
      {
        $group: {
          _id:            { $ifNull: ["$source", "other"] },
          total:          { $sum: 1 },
          revenue:        { $sum: COUNTED_TOTAL },
          ...this.statusSumFields(),
        },
      },
      { $sort: { total: -1 } },
    ]);

    return agg.map((item) => {
      const total   = item.total as number;
      const closed  = (item.closed as number) ?? 0;
      const lost    = (item.lost   as number) ?? 0;
      return {
        source:         (item._id as string) || "other",
        total,
        closed,
        lost,
        revenue:        (item.revenue as number) ?? 0,
        conversionRate: total > 0 ? +((closed / total) * 100).toFixed(1) : 0,
        lostRate:       total > 0 ? +((lost / total) * 100).toFixed(1) : 0,
      };
    });
  }

  // ── 12. Campaign breakdown for a given source ─────────────────────────────────

  async getSourceCampaigns(source: string, dateFrom?: string, dateTo?: string) {
    const match: Record<string, unknown> = {
      ...this.buildDateFilter(dateFrom, dateTo),
      source,
    };

    const agg = await Lead.aggregate([
      { $match: match },
      {
        $group: {
          _id:            { $ifNull: ["$campaign", "(no campaign)"] },
          total:          { $sum: 1 },
          revenue:        { $sum: COUNTED_TOTAL },
          ...this.statusSumFields(),
        },
      },
      { $sort: { total: -1 } },
    ]);

    return agg.map((item) => {
      const total   = item.total as number;
      const closed = (item.closed as number) ?? 0;
      const lost   = (item.lost   as number) ?? 0;
      return {
        campaignId:     (item._id as string) || "(no campaign)",
        total,
        closed,
        lost,
        revenue:        (item.revenue as number) ?? 0,
        conversionRate: total > 0 ? +((closed / total) * 100).toFixed(1) : 0,
        lostRate:       total > 0 ? +((lost / total) * 100).toFixed(1) : 0,
      };
    });
  }

  // ── 12b. Lost-lead analytics — why leads are lost ─────────────────────────────
  // Scopes leads by created date (same basis as the rest of Reports) + optional
  // source, then analyses the "lost" ones: overall lost rate, breakdown by
  // reason / source / agent, and a recent list carrying the reason + note.
  async getLostAnalytics(dateFrom?: string, dateTo?: string, source?: string) {
    const baseMatch = { ...this.buildDateFilter(dateFrom, dateTo), ...this.sourceMatch(source) };
    const lostMatch = { ...baseMatch, status: "lost" };

    const [total, lost] = await Promise.all([
      Lead.countDocuments(baseMatch),
      Lead.countDocuments(lostMatch),
    ]);

    // Null lostReason (legacy lost leads) is bucketed as "unspecified" so it is
    // distinct from the real "other" reason.
    const reasonAgg = await Lead.aggregate<{ _id: string; count: number }>([
      { $match: lostMatch },
      { $group: { _id: { $ifNull: ["$lostReason", "unspecified"] }, count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]);
    const byReason = reasonAgg.map((r) => ({ reason: (r._id as string) || "unspecified", count: r.count }));

    const sourceAgg = await Lead.aggregate<{ _id: string; count: number }>([
      { $match: lostMatch },
      { $group: { _id: { $ifNull: ["$source", "other"] }, count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]);
    const bySource = sourceAgg.map((r) => ({ source: (r._id as string) || "other", count: r.count }));

    const agentAgg = await Lead.aggregate([
      { $match: { ...lostMatch, assignedTo: { $ne: null } } },
      { $group: { _id: "$assignedTo", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 20 },
      { $lookup: { from: "users", localField: "_id", foreignField: "_id", as: "user", pipeline: [{ $project: { name: 1 } }] } },
      { $unwind: { path: "$user", preserveNullAndEmptyArrays: false } },
      { $project: { _id: 0, userId: { $toString: "$_id" }, name: "$user.name", count: 1 } },
    ]);

    // Cross-tab: source × reason. rows = source, columns = reason.
    const srcReasonAgg = await Lead.aggregate<{ _id: { source: string; reason: string }; count: number }>([
      { $match: lostMatch },
      {
        $group: {
          _id: {
            source: { $ifNull: ["$source", "other"] },
            reason: { $ifNull: ["$lostReason", "unspecified"] },
          },
          count: { $sum: 1 },
        },
      },
    ]);
    // Preserve the reason ordering from byReason (most common first) for stable columns.
    const reasons = byReason.map((r) => r.reason);
    const srcMap = new Map<string, Record<string, number>>();
    const reasonTotals: Record<string, number> = {};
    for (const r of srcReasonAgg) {
      const src = (r._id.source as string) || "other";
      const rsn = (r._id.reason as string) || "unspecified";
      if (!srcMap.has(src)) srcMap.set(src, {});
      srcMap.get(src)![rsn] = r.count;
      reasonTotals[rsn] = (reasonTotals[rsn] ?? 0) + r.count;
    }
    const sourceByReasonRows = [...srcMap.entries()]
      .map(([source, counts]) => ({ source, counts, total: Object.values(counts).reduce((a, b) => a + b, 0) }))
      .sort((a, b) => b.total - a.total);

    const recent = await Lead.find(lostMatch)
      .select("name phone source lostReason lostNotes assignedTo updatedAt createdAt")
      .populate("assignedTo", "name")
      .sort({ updatedAt: -1 })
      .limit(100)
      .lean();

    return {
      total,
      lost,
      lostRate: total > 0 ? +((lost / total) * 100).toFixed(1) : 0,
      byReason,
      bySource,
      byAgent: agentAgg as { userId: string; name: string; count: number }[],
      sourceByReason: { reasons, rows: sourceByReasonRows, reasonTotals },
      recent: recent.map((l) => ({
        id: String(l._id),
        name: l.name,
        phone: l.phone ?? null,
        source: l.source ?? null,
        reason: (l as unknown as { lostReason?: string }).lostReason ?? null,
        notes: (l as unknown as { lostNotes?: string }).lostNotes ?? null,
        agent: (l.assignedTo as unknown as { name?: string } | null)?.name ?? null,
        lostAt: (l.updatedAt as Date | undefined)?.toISOString?.() ?? null,
      })),
    };
  }

  // ── 12c. Lost leads — filterable + paginated list (for the Lost tab table) ────
  async getLostLeads(opts: {
    dateFrom?: string; dateTo?: string; source?: string; reason?: string;
    agentId?: string; search?: string; notes?: string; page?: string; limit?: string;
  }) {
    const page  = Math.max(1, parseInt(opts.page ?? "1", 10));
    const limit = Math.min(200, Math.max(1, parseInt(opts.limit ?? "20", 10)));
    const skip  = (page - 1) * limit;

    const query: Record<string, unknown> = {
      ...this.buildDateFilter(opts.dateFrom, opts.dateTo),
      ...this.sourceMatch(opts.source),
      status: "lost",
    };
    if (opts.reason) {
      query.lostReason = opts.reason === "unspecified" ? { $in: [null, ""] } : opts.reason;
    }
    if (opts.agentId) query.assignedTo = new mongoose.Types.ObjectId(opts.agentId);

    const and: Record<string, unknown>[] = [];
    if (opts.search) {
      const r = new RegExp(opts.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      and.push({ $or: [{ name: r }, { phone: r }] });
    }
    if (opts.notes) {
      const r = new RegExp(opts.notes.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      and.push({ lostNotes: r });
    }
    if (and.length) query.$and = and;

    const [rows, total] = await Promise.all([
      Lead.find(query)
        .select("name phone source lostReason lostNotes assignedTo updatedAt createdAt")
        .populate("assignedTo", "name")
        .sort({ updatedAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Lead.countDocuments(query),
    ]);

    return {
      data: rows.map((l) => ({
        id: String(l._id),
        name: l.name,
        phone: l.phone ?? null,
        source: l.source ?? null,
        reason: (l as unknown as { lostReason?: string }).lostReason ?? null,
        notes: (l as unknown as { lostNotes?: string }).lostNotes ?? null,
        agent: (l.assignedTo as unknown as { name?: string } | null)?.name ?? null,
        lostAt: (l.updatedAt as Date | undefined)?.toISOString?.() ?? null,
      })),
      pagination: {
        total, page, limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        hasNextPage: page * limit < total,
        hasPrevPage: page > 1,
      },
    };
  }

  // ── 13. Status breakdown by period (for comparing periods) ────────────────────

  async getStatusByPeriod(
    period: "daily" | "weekly" | "monthly",
    status: LeadStatus,
    dateFrom?: string,
    dateTo?: string,
  ) {
    const match = {
      ...this.buildDateFilter(dateFrom, dateTo),
      status,
      // Closings: only those that count in sales (2026-12-25)
      ...(status === "closed" ? COUNTED_LEAD : {}),
    };

    const groupId =
      period === "daily"
        ? { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }
        : period === "weekly"
        ? { year: { $isoWeekYear: "$createdAt" }, week: { $isoWeek: "$createdAt" } }
        : { year: { $year: "$createdAt" }, month: { $month: "$createdAt" } };

    return Lead.aggregate([
      { $match: match },
      { $group: { _id: groupId, count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]);
  }
}
