/**
 * "Don't count in sales" (services/notCountedService.ts, 2026-12-25, ported from the Sales CRM), on a scratch database.
 * Bangalore: rupees, no commission, no Sales Manager setting.
 *   1. Who: a Super Admin marks and unmarks; a team leader, a salesperson cannot. A reason is needed; only a closed
 *      sale (one with an enrolment); not twice.
 *   2. Marked: the close and its money leave every count — the leaderboard (closings, status counts), Reports (revenue
 *      overview + pending, user rankings, overview closed), the team page's member stats, rewards, a person's lead
 *      stats — while another sale of the same person still counts, and the lead (still "closed"), its payments and the
 *      enrolment stay.
 *   3. Counted again: every figure back; the lead's history says both.
 *
 * Run by not-counted-check.sh. Scratch database only.
 */
import type { NextFunction, Response } from "express";
import { Types } from "mongoose";
import type { AuthenticatedRequest, IRole } from "../src/types/index.js";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/crm-not-counted-scratch$/.test(uri)) {
  console.error(`Refusing to run: MONGODB_URI must be the scratch database, got "${uri}"`);
  process.exit(1);
}
let failures = 0, checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (ok) console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  else { failures++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
const section = (s: string) => console.log(`\n${s}`);
const j = (v: unknown) => String(JSON.stringify(v)).slice(0, 400);
const statusOf = (e: unknown) => (e as { status?: number }).status;
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

const vapid = (await import("web-push")).default.generateVAPIDKeys();
Object.assign(process.env, {
  VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey,
  JWT_SECRET: "not-counted-check-jwt-0123456789", JWT_REFRESH_SECRET: "not-counted-check-refresh-0123456789",
  NODE_ENV: "test", RUN_SCHEDULERS: "false", ROOT_ERP_SECRET: "",
  HRMS_API_URL: "", HRMS_CLIENT_ID: "", HRMS_INTEGRATION_SECRET: "",
  FINANCE_API_URL: "", FINANCE_CLIENT_ID: "", FINANCE_INTEGRATION_SECRET: "", FINANCE_ORG_ID: "",
  R2_ACCOUNT_ID: "", R2_ACCESS_KEY_ID: "", R2_SECRET_ACCESS_KEY: "",
});

const mongoose = (await import("mongoose")).default;
await mongoose.connect(uri);
await mongoose.connection.dropDatabase();
const db = mongoose.connection.db!;

const now = Date.now();
const ago = (min: number) => new Date(now - min * 60_000);
const monthIn = (offsetMs: number) => new Date(now + offsetMs).toISOString().slice(0, 7);
const dubaiMonth = monthIn(4 * 3_600_000);   // rewards' month
const istMonth = monthIn(5.5 * 3_600_000);   // the leaderboard's

const staffRole = new Types.ObjectId(), superRole = new Types.ObjectId();
await db.collection("roles").insertMany([
  { _id: staffRole, roleName: "Sales Staff", isSystemRole: false, permissions: {} },
  { _id: superRole, roleName: "Super Admin", isSystemRole: true, permissions: {} },
]);
type Person = { _id: Types.ObjectId; name: string; email: string; role: Types.ObjectId };
const u = (name: string, role = staffRole): Person & { password: string; status: string } =>
  ({ _id: new Types.ObjectId(), name, email: `${name.split(" ")[0]!.toLowerCase()}@t.local`, password: "x", role, status: "active" });
const lead1 = u("Lee Leader"), ace = u("Ace Seller"), sup = u("Sue Super", superRole);
await db.collection("users").insertMany([lead1, ace, sup]);
const teamId = new Types.ObjectId();
await db.collection("teams").insertOne({ _id: teamId, name: "BLR 1", leaders: [lead1._id], members: [lead1._id, ace._id], status: "active", settings: {} });
const course = new Types.ObjectId();
await db.collection("courses").insertOne({ _id: course, name: "Mastering Forex", amount: 15000, isActive: true });

const lead = (who: { _id: Types.ObjectId }, amounts: number[], name: string, sellingAmount: number) => ({
  _id: new Types.ObjectId(), name, phone: `+9198${Math.floor(Math.random() * 1e8)}`, status: "closed", assignedTo: who._id, assignedAt: ago(600),
  team: teamId, reporter: who._id, sellingAmount, course, closedAt: ago(35),
  payments: amounts.map((a, i) => ({ _id: new Types.ObjectId(), amount: a, paidAt: ago(30 + i), addedBy: who._id })),
  notes: [], activityLogs: [], reminders: [], createdAt: ago(600), updatedAt: ago(30),
});
const big = lead(lead1, [6000, 5000], "Big close", 11000);   // the ₹11,000 close, in two payments
const small = lead(lead1, [2000], "Small close", 3000);       // the same person's other sale: still counts (₹1,000 owed)
const aceLead = lead(ace, [1500], "Ace close", 1500);
const open = { ...lead(ace, [], "Open lead", 0), status: "followup", sellingAmount: null, course: null, closedAt: null }; // no enrolment, nothing owed
await db.collection("leads").insertMany([big, small, aceLead, open]);
const stu = (l: { _id: Types.ObjectId; assignedTo: Types.ObjectId; name: string }, fee: number) => ({
  _id: new Types.ObjectId(), leadId: l._id, name: `S ${l.name}`, email: `${String(l._id)}@s.local`, phone: "+919800000000", course,
  assignedTo: l.assignedTo, team: teamId, totalFee: fee, paidAmount: fee, pendingAmount: 0, status: "active",
  enrollmentNumber: `EN-${String(l._id).slice(-6)}`, enrollmentDate: ago(25), createdAt: ago(25), updatedAt: ago(25),
});
const bigS = stu(big, 11000), smallS = stu(small, 2000), aceS = stu(aceLead, 1500);
await db.collection("students").insertMany([bigS, smallS, aceS]);

// The models populate needs, then the services.
await import("../src/models/Course.js");
await import("../src/models/Role.js");
await import("../src/models/User.js");
const svc = await import("../src/services/notCountedService.js");
const { getLeaderboard } = await import("../src/controllers/reportController.js");
const { ReportService } = await import("../src/services/reportService.js");
const { TeamService } = await import("../src/services/teamService.js");
const { closedBy } = await import("../src/services/rewardsService.js");
const { LeadService } = await import("../src/services/leadService.js");

const role = (id: Types.ObjectId) =>
  ({ _id: id, roleName: id.equals(superRole) ? "Super Admin" : "Sales Staff", isSystemRole: id.equals(superRole) }) as unknown as IRole;
const as = (p: Person) => ({ userId: String(p._id), role: role(p.role) });
const me = String(lead1._id);

type BoardEntry = { userId: string; closings: number; leadCounts: Record<string, number> };
async function leaderboard(): Promise<BoardEntry[]> {
  let body: { data?: { entries?: BoardEntry[] } } = {};
  let failed: unknown = null;
  const res = { status() { return this; }, json(b: typeof body) { body = b; return this; } } as unknown as Response;
  const next: NextFunction = (e?: unknown) => { failed = e ?? null; };
  await getLeaderboard({ query: { month: istMonth } } as unknown as AuthenticatedRequest, res, next);
  if (failed) throw failed;
  return body.data?.entries ?? [];
}

type Ranked = { userId?: unknown; revenue?: number; closed?: number };
type MemberStat = { user: { _id: unknown }; closed: number; totalPayments: number };
const figures = async () => {
  const row = (await leaderboard()).find((e) => e.userId === me);
  const reports = new ReportService();
  const overview = await reports.getRevenueOverview();
  const ranks = (await reports.getUserRankings()) as Ranked[];
  const rank = ranks.find((r) => String(r.userId) === me);
  const leadOverview = await reports.getOverview();
  const members = (await new TeamService().getTeamMemberStats(String(teamId))) as unknown as MemberStat[];
  const member = members.find((m) => String(m.user._id) === me);
  const stats = await new LeadService().getUserLeadStats(me);
  return {
    boardClosings: row?.closings, boardClosed: row?.leadCounts.closed ?? 0,
    reportTotal: overview.totalRevenue, reportPending: overview.totalPending,
    rankRevenue: rank?.revenue, rankClosed: rank?.closed,
    overviewClosed: leadOverview.summary.closed,
    memberClosed: member?.closed, memberPaid: member?.totalPayments,
    rewards: await closedBy([lead1._id], dubaiMonth),
    myClosed: stats.closed,
  };
};

section("Before");
const before = await figures();
const want = {
  boardClosings: 2, boardClosed: 2, reportTotal: 14500, reportPending: 1000, rankRevenue: 13000, rankClosed: 2,
  overviewClosed: 3, memberClosed: 2, memberPaid: 13000, rewards: 13000, myClosed: 2,
};
check("₹13,000 and 2 closings everywhere", j(before) === j(want), `${j(before)} vs ${j(want)}`);

section("1. Who");
let err = "";
try { await svc.markNotCounted(String(big._id), as(ace), "Not a sale"); } catch (e) { err = `${statusOf(e)} ${messageOf(e)}`; }
check("a salesperson: refused", /^403/.test(err), err);
err = ""; try { await svc.markNotCounted(String(big._id), as(lead1), "Not a sale"); } catch (e) { err = `${statusOf(e)}`; }
check("a team leader: refused", err === "403", err);
err = ""; try { await svc.markNotCounted(String(big._id), as(sup), " x "); } catch (e) { err = `${statusOf(e)}`; }
check("no real reason: refused", err === "400", err);
err = ""; try { await svc.markNotCounted(String(open._id), as(sup), "Not a sale"); } catch (e) { err = `${statusOf(e)} ${messageOf(e)}`; }
check("a lead with no enrolment: refused", /^409 Only a closed sale/.test(err), err);
err = ""; try { await svc.markNotCounted("nope", as(sup), "Not a sale"); } catch (e) { err = `${statusOf(e)}`; }
check("a bad id: not found", err === "404", err);
const st = await svc.notCountedStatus(String(big._id), as(ace));
check("the lead page asks: a close, this person may not change it", st.closed && !st.mayMark && st.notCountedInSales === null && st.amount === 11000, j(st));

section("2. Marked by a Super Admin");
const marked = await svc.markNotCounted(String(big._id), as(sup), "Closed by the team leader, not a sales close");
check("marked: who, when, why, a person's mark; ₹11,000 held back",
  marked.notCountedInSales?.byName === "Sue Super" && /team leader/.test(marked.notCountedInSales?.reason ?? "")
  && marked.notCountedInSales?.source === "person" && marked.amount === 11000, j(marked));
err = ""; try { await svc.markNotCounted(String(big._id), as(sup), "Again"); } catch (e) { err = `${statusOf(e)}`; }
check("not twice", err === "409", err);
const after = await figures();
check("leaderboard: 1 closing, 1 closed", after.boardClosings === 1 && after.boardClosed === 1, j(after));
check("Reports: total revenue less ₹11,000, pending unchanged", after.reportTotal === 3500 && after.reportPending === 1000, j(after));
check("Reports: user rankings less ₹11,000 and one closing", after.rankRevenue === 2000 && after.rankClosed === 1, j(after));
check("Reports: overview closed one fewer", after.overviewClosed === 2, j(after));
check("team page: member closed one fewer, ₹2,000 paid", after.memberClosed === 1 && after.memberPaid === 2000, j(after));
check("rewards: ₹2,000", after.rewards === 2000, j(after));
check("their own lead stats: closed one fewer", after.myClosed === 1, j(after));
type LeadDoc = { payments: { notCounted?: boolean }[]; status: string; notCountedInSales?: unknown; activityLogs: { action: string; description: string }[] };
const bigNow = await db.collection("leads").findOne({ _id: big._id }) as LeadDoc | null;
check("the lead stays closed, its payments stay, each marked", bigNow?.payments.length === 2 && bigNow.payments.every((p) => p.notCounted === true) && bigNow.status === "closed");
check("…its history says so", !!bigNow?.activityLogs.some((a) => a.action === "sale_not_counted" && /team leader/.test(a.description)));
const bigSNow = await db.collection("students").findOne({ _id: bigS._id }) as { notCountedInSales?: { byName?: string } } | null;
check("the enrolment stays, marked", bigSNow?.notCountedInSales?.byName === "Sue Super");
// A payment added after the mark counts nowhere either: the lead's mark is checked too.
await db.collection("leads").updateOne({ _id: big._id }, { $push: { payments: { _id: new Types.ObjectId(), amount: 700, paidAt: ago(5), addedBy: lead1._id } } } as never);
const later = await figures();
check("a payment added since the mark: counted nowhere", later.reportTotal === 3500 && later.rankRevenue === 2000 && later.rewards === 2000, j(later));
await db.collection("leads").updateOne({ _id: big._id }, { $pull: { payments: { amount: 700 } } } as never);

section("3. Counted again");
err = ""; try { await svc.markCounted(String(big._id), as(ace)); } catch (e) { err = `${statusOf(e)}`; }
check("a salesperson may not", err === "403", err);
const back = await svc.markCounted(String(big._id), as(sup));
check("a Super Admin counts it again", back.notCountedInSales === null, j(back));
const again = await figures();
check("every figure back as it was", j(again) === j(before), `${j(before)} vs ${j(again)}`);
const bigBack = await db.collection("leads").findOne({ _id: big._id }) as LeadDoc | null;
check("payments unmarked, history says both", !!bigBack && bigBack.payments.every((p) => p.notCounted === undefined) && !bigBack.notCountedInSales
  && bigBack.activityLogs.some((a) => a.action === "sale_counted"));
const bigSBack = await db.collection("students").findOne({ _id: bigS._id }) as { notCountedInSales?: unknown } | null;
check("the enrolment unmarked", !!bigSBack && !bigSBack.notCountedInSales);
err = ""; try { await svc.markCounted(String(big._id), as(sup)); } catch (e) { err = `${statusOf(e)}`; }
check("counting it again twice: said so", err === "409", err);

await mongoose.disconnect();
console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
