import type { Model } from "mongoose";
import { Types } from "mongoose";
import { ActivityDay } from "../models/ActivityDay.js";
import { ActivityEvent } from "../models/ActivityEvent.js";
import { CallLog } from "../models/CallLog.js";
import { Course } from "../models/Course.js";
import { FinanceHandover } from "../models/FinanceHandover.js";
import { Lead } from "../models/Lead.js";
import { LeadTransfer } from "../models/LeadTransfer.js";
import { OldBooksSale } from "../models/OldBooksSale.js";
import { Role } from "../models/Role.js";
import { Student } from "../models/Student.js";
import { Team } from "../models/Team.js";
import { TeamMessage } from "../models/TeamMessage.js";
import { User } from "../models/User.js";
import { WhatsAppMessage } from "../models/WhatsAppMessage.js";
import { CRM_MODULES } from "../types/index.js";
import { DEMO_ADMIN } from "./people.js";

/*
 * The demo's made-up CRM (demo/inside.ts): a sales team, a hundred days of leads, and what came of them. Nobody here
 * exists — names are put together from two short lists, phones are a digit too long to be anybody's, addresses are on a
 * domain kept for examples. The same seed gives the same people; dates are counted back from today, so "today" and
 * "this month" are always full. Every record goes through this CRM's own models, so the pages find what they expect.
 */
const SPEC = { seed: 23, teams: ["Tigers", "Royals"], tzHours: 5.5, scale: 23, inrPerAed: 25 };

const FIRST = ["Aarav", "Maya", "Omar", "Lina", "Rohan", "Sara", "Yusuf", "Nadia", "Kiran", "Tara", "Hassan", "Priya", "Adil", "Meera", "Zayd", "Anika", "Farid", "Isha", "Samir", "Leela", "Tariq", "Divya", "Imran", "Noor", "Vikram", "Rania", "Arjun", "Salma", "Kabir", "Dina"];
const LAST = ["Verma", "Haddad", "Menon", "Rahman", "Kapoor", "Nasser", "Pillai", "Aziz", "Shetty", "Farouk", "Iyer", "Saleh", "Bose", "Karim", "Nair", "Habib", "Rao", "Malik", "Das", "Qureshi"];
const SOURCES = ["META LEADS", "META LEADS", "META LEADS", "GOOGLE ADS", "GOOGLE ADS", "REFERRAL", "WEBSITE", "WALK-IN"];
const CAMPAIGNS = ["Weekend Batch", "New Year Intake", "Free Workshop", "Evening Batch"];
const LOST = ["price_too_high", "not_interested", "competitor", "unresponsive", "budget_issue", "wrong_timing", "not_enquired", "other"];
// Fees in dirhams, as the Dubai demo's; SPEC.scale makes them rupees. The last figure: the bonus, in dollars.
const COURSES = [["Trading Foundations", 3500, 0], ["Market Mastery", 7500, 100], ["Advanced Derivatives", 12000, 250], ["Mentorship Programme", 18000, 500]] as const;
const NOTES = ["Asked for the course outline", "Wants a call back in the evening", "Comparing with another institute", "Discussing with family", "Asked about instalments", "Shared the brochure", "Very interested, checking dates"];
const METHODS = ["bank_transfer", "card", "pos", "cash", "easebuzz_emi", "razorpay"] as const;
const QC_NOTES = ["Clear opening, asked good questions", "Should confirm the next step before closing the call", "Explained the instalments well"];
const DAY = 86_400_000, MIN = 60_000;

/** A small repeatable random source: the same seed, the same demo. */
function rng(seed: number) {
  let s = seed >>> 0;
  const next = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (a: number, b: number) => a + Math.floor(next() * (b - a + 1)), pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!, chance: (p: number) => next() < p };
}

type Row = Record<string, any>;

/** Through the model for its defaults and its rules, then straight to the collection: no hooks, so nothing is announced. */
async function put(model: Model<any>, rows: Row[]): Promise<void> {
  const docs = rows.map((r) => {
    const d = new model(r), bad = d.validateSync();
    if (bad) throw new Error(`${model.modelName}: ${bad.message}`);
    const o = d.toObject({ depopulate: true, virtuals: false, getters: false }) as Row;
    if (model.schema.path("createdAt")) o.createdAt = r.createdAt ?? new Date();
    if (model.schema.path("updatedAt")) o.updatedAt = r.updatedAt ?? o.createdAt ?? new Date();
    return o;
  });
  for (let i = 0; i < docs.length; i += 1000) await model.collection.insertMany(docs.slice(i, i + 1000));
}

/** What the call recorder's players play here: two soft notes, a second long, nobody's voice. */
function chime(): string {
  const rate = 4000, n = rate, b = Buffer.alloc(44 + n);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write("data", 36); b.writeUInt32LE(n, 40);
  for (let i = 0; i < n; i++) b[44 + i] = 128 + Math.round(30 * Math.sin((2 * Math.PI * (i < n / 2 ? 440 : 554) * i) / rate) * (1 - (i % (n / 2)) / (n / 2)));
  return `data:audio/wav;base64,${b.toString("base64")}`;
}

export async function seedDemo(now = new Date()): Promise<void> {
  const r = rng(SPEC.seed), tz = SPEC.tzHours * 3_600_000;
  // Ids from the same source, so a sign-in or a link still points at the same person after a rebuild.
  const oid = () => new Types.ObjectId(`6a00${Array.from({ length: 20 }, () => r.int(0, 15).toString(16)).join("")}`);
  // A moment in the working day (10:00–20:00 there), that many days ago; today, between the morning and now.
  const ago = (days: number) => {
    const l = new Date(now.getTime() + tz - days * DAY), open = Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate(), 10) - tz;
    const span = days === 0 ? Math.max(10 * MIN, Math.min(600 * MIN, now.getTime() - open)) : 600 * MIN;
    return new Date(Math.min(open + Math.floor(r.next() * span), now.getTime() - MIN));
  };
  const dayKey = (d: Date) => new Date(d.getTime() + tz).toISOString().slice(0, 10);
  const today = new Date(`${dayKey(now)}T00:00:00Z`).getTime() - tz;
  /** A payment's day as this CRM keeps it: that local date at 00:00 UTC. */
  const payDay = (d: Date) => new Date(`${dayKey(d)}T00:00:00.000Z`);
  const used = new Set<string>();
  const person = () => { for (;;) { const n = `${r.pick(FIRST)} ${r.pick(LAST)}`; if (!used.has(n)) { used.add(n); return n; } } };
  let phoneN = SPEC.seed * 1000, ext = 100, enr = 1000, inv = 5000;
  // Eleven digits after +91, where a number has ten.
  const phone = () => `+91555501${String(++phoneN % 100_000).padStart(5, "0")}`;

  // ─── People ──────────────────────────────────────────────────────────────────
  const allow = (views: string[], full: string[] = []) => Object.fromEntries(CRM_MODULES.map((m) => { const f = full.includes(m), v = f || views.includes(m); return [m, { view: v, create: f, edit: f, delete: false, approve: f, export: f }]; }));
  const everything = Object.fromEntries(CRM_MODULES.map((m) => [m, { view: true, create: true, edit: true, delete: true, approve: true, export: true }]));
  const roles = { admin: new Types.ObjectId(DEMO_ADMIN.roleId), manager: oid(), leader: oid(), exec: oid() }, own = ["balancePayments", "mentors", "whatsapp", "enrolments"];
  await put(Role, [
    { _id: roles.admin, roleName: "Super Admin", description: "Everything", isSystemRole: true, permissions: everything },
    { _id: roles.manager, roleName: "Sales Manager", description: "All the teams", permissions: allow(["dashboard", "users", "courses", "settings"], ["leads", "teams", "reminders", "reports", "students", "tracker", ...own]) },
    { _id: roles.leader, roleName: "Team Leader", description: "Their own team", permissions: allow(["dashboard", "teams", "courses", "reports", "students"], ["leads", "reminders", ...own]) },
    { _id: roles.exec, roleName: "Sales Executive", description: "Their own leads", permissions: allow(["dashboard", "courses"], ["leads", "reminders", ...own]) },
  ]);
  interface Person { _id: Types.ObjectId; name: string; email: string; role: Types.ObjectId; designation: string; extension: string; status: string; skill: number; createdAt: Date }
  const make = (role: Types.ObjectId, designation: string, status = "active"): Person => { const name = person(); return { _id: oid(), name, email: `${name.toLowerCase().replace(/\s+/g, ".")}@crm-demo.example`, role, designation, extension: String(++ext), status, skill: 0.6 + r.next() * 0.9, createdAt: ago(r.int(200, 600)) }; };
  const admin = { ...make(roles.admin, "Administrator"), _id: new Types.ObjectId(DEMO_ADMIN.id), name: DEMO_ADMIN.name, email: DEMO_ADMIN.email };
  const manager = make(roles.manager, "Sales Manager");
  const teams = SPEC.teams.map((name) => ({ _id: oid(), name, leader: make(roles.leader, "Team Leader"), members: Array.from({ length: r.int(4, 5) }, () => make(roles.exec, "Sales Executive")) }));
  const left = make(roles.exec, "Sales Executive", "inactive");
  const sellers = teams.flatMap((t) => [t.leader, ...t.members]);
  const teamOf = new Map(teams.flatMap((t) => [t.leader, ...t.members].map((u) => [String(u._id), t] as const)));
  // The password is not one: nobody signs in to the demo with a password.
  await put(User, [admin, manager, ...sellers, left].map((u) => ({ ...u, password: "no-password-sign-in", currency: "INR", currencyAt: u.createdAt })));
  await put(Team, teams.map((t) => ({ _id: t._id, name: t.name, description: `The ${t.name} sales team`, leaders: [t.leader._id], members: [t.leader, ...t.members].map((m) => m._id), createdAt: ago(400),
    settings: { autoAssign: true, splitMode: "round_robin", splitStrategy: "scheduled", includedMembers: t.members.map((m) => m._id), splitTime: "10:00", splitTimes: ["10:00", "16:00"], roundRobinStartDate: ago(100) } })));
  const courses = COURSES.map(([name, fee, bonus]) => ({ _id: oid(), name, description: `${name}: classes, practice and a mentor.`, amount: Math.round(fee * SPEC.scale), bonusAmount: bonus, lmsCourseSlug: name.toLowerCase().replace(/\s+/g, "-"), lmsCourseSlugs: [name.toLowerCase().replace(/\s+/g, "-")], createdAt: ago(400) }));
  await put(Course, courses);

  // ─── Leads and what came of them ─────────────────────────────────────────────
  const leads: Row[] = [], students: Row[] = [], handovers: Row[] = [], logs: Row[] = [];
  const statusLog = (by: Types.ObjectId, from: string, to: string, at: Date) => ({ action: "status_changed", description: `Status changed from "${from}" to "${to}"`, performedBy: by, changes: { status: { from, to } }, createdAt: at });

  const close = (lead: Row, owner: Person, at: Date, first: number, course: (typeof courses)[number]) => {
    const team = teamOf.get(String(owner._id)) ?? teams[0]!, fee = course.amount, sid = oid(), number = `ENR-${++enr}`, invoice = `INV-${++inv}`, method = r.pick(METHODS);
    const daysSince = Math.floor((now.getTime() - at.getTime()) / DAY), hasBonus = course.bonusAmount > 0 && r.chance(0.7);
    Object.assign(lead, { status: "closed", closedAt: at, sellingAmount: fee, course: course._id, updatedAt: at, lastFollowupDate: at, reminders: [], demoScheduled: true, demoAttended: r.chance(0.8), initialLeadResponse: "very_interested" });
    lead.activityLogs.push(statusLog(owner._id, "followup", "closed", at));
    lead.payments.push({ amount: first, paidAt: payDay(at), note: "Enrolment", addedBy: owner._id, method, createdAt: at, updatedAt: at });
    if (first < fee && daysSince > 10 && r.chance(0.6)) {
      const later = new Date(at.getTime() + r.int(5, 9) * DAY), approved = r.chance(0.8);
      lead.payments.push({ amount: r.chance(0.7) ? fee - first : Math.round((fee - first) / 1000) * 500, paidAt: payDay(later), note: "Balance", addedBy: owner._id, method, createdAt: later, updatedAt: later,
        finance: { externalId: `demo-${enr}`, method, sentAt: later, state: approved ? "approved" : "pending", ...(approved ? { decidedAt: new Date(later.getTime() + 3 * 3_600_000) } : {}) } });
    }
    const paid = lead.payments.reduce((s: number, p: Row) => s + (p.finance?.state === "pending" ? 0 : p.amount), 0), dropped = r.chance(0.03), roll = r.next();
    // A later payment is only taken on an enrolment finance has approved.
    const state = daysSince < 1 ? "pending" : lead.payments.length > 1 || roll < 0.85 ? "approved" : roll < 0.95 ? "pending" : "returned";
    const decided = new Date(Math.min(at.getTime() + DAY, now.getTime()));
    students.push({ _id: sid, name: lead.name, phone: lead.phone, email: lead.email, leadId: lead._id, enrollmentNumber: number, assignedTo: owner._id, course: course._id, team: team._id, language: r.pick(["English", "Malayalam", "Hindi/Urdu", "Tamil"]),
      initialLeadResponse: lead.initialLeadResponse, primaryConcern: lead.primaryConcern, demoScheduled: true, demoAttended: lead.demoAttended, firstContactTime: lead.firstContactTime, lastFollowupDate: at,
      totalFee: fee, paidAmount: paid, pendingAmount: fee - paid, feeStatus: paid >= fee ? "paid" : "partial", paymentMethod: method, payments: [{ method, amount: first, paidAt: payDay(at) }], enrollmentDate: at, status: dropped ? "dropped" : daysSince > 75 && r.chance(0.5) ? "graduated" : "active",
      hasBonus, bonusAmount: hasBonus ? course.bonusAmount : 0, financeInvoiceId: `demo-${inv}`, financeInvoiceNumber: invoice, financeSyncedAt: at, createdAt: at, updatedAt: at });
    handovers.push({ studentId: sid, leadId: lead._id, status: "sent", payload: { demo: true }, attempts: 1, invoiceId: `demo-${inv}`, invoiceNumber: invoice, sentAt: at, approvalState: state, checkedAt: decided,
      ...(state === "approved" ? { approvedAt: decided } : {}), ...(state === "returned" ? { returnedReason: r.pick(["Receipt unreadable", "Wrong course on the form", "Payment proof missing"]), returnedAt: decided, returnedNotifiedAt: decided } : {}), createdAt: at });
  };

  for (let day = 100; day >= 0; day--) {
    const count = Math.max(4, Math.round(sellers.length * 2.2 * (0.7 + r.next() * 0.6) * (day === 0 ? 0.6 : 1)));
    for (let i = 0; i < count; i++) {
      // The newest few wait, with a team and nobody yet, for that team's next split.
      const waiting = day === 0 && i < 6;
      const createdAt = ago(day), owner = waiting ? null : r.chance(0.03) ? left : r.chance(0.04) ? null : r.pick(sellers), name = `${r.pick(FIRST)} ${r.pick(LAST)}`, source = r.pick(SOURCES);
      const lead: Row = { _id: oid(), name, phone: phone(), ...(r.chance(0.6) ? { email: `${name.toLowerCase().replace(/\s+/g, ".")}@mail.crm-demo.example` } : {}), source, reporter: admin._id, status: "new", assignedTo: owner?._id ?? null, team: owner ? teamOf.get(String(owner._id))?._id ?? null : waiting ? teams[i % teams.length]!._id : null,
        ...(/META|GOOGLE/.test(source) ? { platform: source.startsWith("META") ? "meta" : "google", campaign: r.pick(CAMPAIGNS) } : {}), course: r.chance(0.5) ? r.pick(courses)._id : null, notes: [], reminders: [], payments: [], createdAt, updatedAt: createdAt,
        activityLogs: [{ action: "lead_created", description: "Lead created", performedBy: admin._id, createdAt }] };
      leads.push(lead);
      if (!owner) continue;
      lead.status = "assigned"; lead.assignedAt = createdAt;
      lead.activityLogs.push({ action: "lead_assigned", description: `Lead assigned to ${owner.name}`, performedBy: admin._id, createdAt });
      const touch = (after: number) => ago(Math.max(0, day - after));
      const later = (at: Date) => (at > lead.updatedAt ? at : lead.updatedAt as Date);
      const note = (when: Date) => { const at = later(when); lead.notes.push({ content: r.pick(NOTES), author: owner._id, createdAt: at, updatedAt: at }); lead.activityLogs.push({ action: "note_added", description: "Note added", performedBy: owner._id, createdAt: at }); Object.assign(lead, { updatedAt: at, lastFollowupDate: at, firstContactTime: lead.firstContactTime ?? at, primaryConcern: lead.primaryConcern ?? r.pick(["risk", "price", "time", "trust"]), initialLeadResponse: lead.initialLeadResponse ?? r.pick(["very_interested", "let_me_think"]) }); };
      // As the call recorder app files them: a type, and a length that is 0 unless somebody picked up.
      const rings = (n: number) => { for (; n > 0; n--) {
        const at = touch(r.int(0, 5)), answered = r.chance(0.6), out = r.chance(0.85);
        lead.callCount = (lead.callCount ?? 0) + 1; if (!answered) lead.callNotConnected = (lead.callNotConnected ?? 0) + 1;
        if (!lead.lastCallAt || at > lead.lastCallAt) lead.lastCallAt = at;
        logs.push({ _id: oid(), leadId: lead._id, contactName: name, phoneNumber: lead.phone, callType: answered ? (out ? "Outbound" : "Inbound") : out ? "Notanswered" : "Missed", callDirection: out ? "outbound" : "inbound", callDuration: answered ? r.int(25, 540) : 0, callDate: at, agentExtension: owner.extension, agentName: owner.name, initiatedBy: owner._id, source: "call_recorder_app", createdAt: at });
      } };
      if (day === 0 && r.chance(0.4)) continue;
      const roll = r.next() / owner.skill;
      rings(r.int(1, 3));
      if (roll < 0.07 && day >= 2) {
        note(touch(0)); if (r.chance(0.6)) note(touch(1));
        const at = later(touch(Math.min(day, r.int(1, 9)))), course = r.pick(courses);
        close(lead, owner, at, r.chance(0.45) ? course.amount : Math.round((course.amount * r.pick([0.3, 0.4, 0.5])) / 500) * 500, course);
      } else if (roll < 0.085 && day >= 1) {
        // Booked with a deposit, the rest to come.
        note(touch(0)); const at = later(touch(r.int(1, 4))), course = r.pick(courses), to = r.pick(["booking", "partialbooking"]);
        Object.assign(lead, { status: to, closedAt: at, course: course._id, sellingAmount: course.amount, updatedAt: at }); lead.activityLogs.push(statusLog(owner._id, "followup", to, at));
        lead.payments.push({ amount: Math.round((course.amount * 0.1) / 500) * 500, paidAt: payDay(at), note: "Booking", addedBy: owner._id, method: r.pick(METHODS), createdAt: at, updatedAt: at });
      } else if (roll < 0.25 && day >= 1) {
        note(touch(0)); const at = later(touch(r.int(1, 6)));
        Object.assign(lead, { status: "lost", lostReason: r.pick(LOST), lostNotes: r.pick(["Chose a cheaper option", "Not the right time", "Could not reach after the first call"]), updatedAt: at });
        lead.activityLogs.push(statusLog(owner._id, "followup", "lost", at));
      } else if (roll < 0.45) {
        const at = later(touch(r.int(0, 3))), to = r.pick(["not_connected", "not_connected", "mia", "callback", "cnc", "pending_response", "language_barrier"]);
        Object.assign(lead, { status: to, updatedAt: at }); lead.activityLogs.push(statusLog(owner._id, "assigned", to, at));
      } else if (roll < 0.95) {
        note(touch(0)); if (r.chance(0.5)) note(touch(r.int(1, 5)));
        lead.status = "followup"; lead.activityLogs.push(statusLog(owner._id, "assigned", "followup", lead.updatedAt));
        // An old one mostly has its next step behind it; a recent one, ahead.
        if (day < 25 ? r.chance(0.7) : r.chance(0.08)) {
          const at = new Date(now.getTime() + r.int(-2, 5) * DAY + r.int(-4, 4) * 3_600_000), past = at < now;
          lead.reminders.push({ title: r.pick(["Call back", "Send fee details", "Confirm the batch"]), note: "", remindAt: at, createdBy: owner._id, isDone: past && r.chance(0.4), notifiedAt: past ? at : null, warnedAt: past ? at : null, createdAt: lead.updatedAt, updatedAt: lead.updatedAt });
        }
      }
    }
  }
  const openOf = (u: Person, skip = 0) => leads.filter((l) => l.status === "followup" && u._id.equals(l.assignedTo)).slice(skip);
  // Today is never empty: a few closes on today's date, by the stronger sellers.
  const strong = [...sellers].sort((a, b) => b.skill - a.skill);
  for (const [i, owner] of strong.slice(0, 3).entries()) {
    const lead = openOf(owner)[0], course = courses[i % courses.length]!;
    if (lead) close(lead, owner, new Date(Math.max(now.getTime() - (i + 1) * 37 * MIN, today + MIN)), i === 1 ? Math.round((course.amount * 0.4) / 500) * 500 : course.amount, course);
  }
  // A few of the visitor's own, so My Enrolments, My Leads and their reminders are not empty.
  const mine = strong.slice(3, 9).flatMap((u) => openOf(u).slice(-3));
  for (const [i, lead] of mine.entries()) {
    Object.assign(lead, { assignedTo: admin._id, reminders: lead.reminders.map((x: Row) => ({ ...x, createdBy: admin._id })) });
    lead.activityLogs.push({ action: "lead_assigned", description: `Lead assigned to ${admin.name}`, performedBy: admin._id, createdAt: lead.updatedAt });
    if (i % 3 === 0) { const course = courses[i % 4]!; close(lead, admin, new Date(Math.min(now.getTime() - 2 * 3_600_000, Math.max(lead.updatedAt.getTime(), ago(3 + i * 2).getTime()))), i % 2 ? course.amount : Math.round((course.amount * 0.5) / 500) * 500, course); }
    else if (!lead.reminders.length) lead.reminders.push({ title: "Call back", note: "", remindAt: new Date(now.getTime() + (i - 6) * 5 * 3_600_000), createdBy: admin._id, createdAt: lead.updatedAt, updatedAt: lead.updatedAt });
  }
  // The person who left: some of their leads had gone to two others (Users → Transfer leads).
  const [a, b] = [strong[1]!, strong[4]!], moved = [...openOf(a, 1).slice(0, 4), ...openOf(b, 1).slice(0, 3)], when = ago(6);
  await put(LeadTransfer, [{ _id: oid(), from: left._id, fromName: left.name, by: admin._id, byName: admin.name, moved: moved.length, createdAt: when,
    targets: [a, b].map((u) => ({ user: u._id, name: u.name, count: moved.filter((l) => u._id.equals(l.assignedTo)).length, team: teamOf.get(String(u._id))!._id, teamName: teamOf.get(String(u._id))!.name })),
    items: moved.map((l) => ({ lead: l._id, to: l.assignedTo, prevTeam: null, newTeam: l.team, prevStatus: "followup", prevCreatedAt: l.createdAt })) }]);
  for (const l of moved) l.activityLogs.push({ action: "lead_transferred", description: `Transferred from ${left.name}`, performedBy: admin._id, createdAt: when });

  // The latest answered calls have a recording; some of them were listened to and rated.
  const sound = chime();
  for (const [i, c] of logs.filter((l) => l.callDuration > 0).sort((x, y) => y.callDate.getTime() - x.callDate.getTime()).slice(0, 90).entries()) {
    c.recordingUrl = sound;
    if (i % 3 === 2) { const poor = r.chance(0.2); Object.assign(c, { qcRating: poor ? 2 : r.int(3, 5), qcStatus: poor ? "flagged" : "reviewed", qcNotes: r.pick(QC_NOTES), qcReviewedBy: manager._id, qcReviewedAt: new Date(Math.min(now.getTime(), c.callDate.getTime() + 2 * 3_600_000)) }); }
  }
  await put(Lead, leads); await put(Student, students); await put(FinanceHandover, handovers); await put(CallLog, logs);
  await put(OldBooksSale, Array.from({ length: 12 }, (_x, i) => {
    const u = r.pick(sellers), course = r.pick(courses), aed = r.pick([500, 750, 1000, 1500]), at = payDay(ago(i * 2)), pay = { financeId: `demo-old-${i}`, amount: aed * SPEC.inrPerAed, paidAt: at };
    return { _id: oid(), financeInvoiceId: oid(), invoiceNumber: `OLD-${201 + i}`, customerName: `${r.pick(FIRST)} ${r.pick(LAST)}`, course: course.name, courseRef: course._id, salespersonName: u.name, salespersonEmail: u.email, assignedTo: u._id, team: teamOf.get(String(u._id))!._id,
      fee: aed * 4, currency: "AED", issueDate: ago(300 + i * 5), status: i % 4 ? "partially_paid" : "paid", balance: i % 4 ? aed : 0, payments: [{ ...pay, aed, method: "bank_transfer", note: "", oldBooks: true }], allPayments: [pay], paidInFullAt: i % 4 ? null : at, syncedAt: now, createdAt: at };
  }));

  // ─── WhatsApp chats ──────────────────────────────────────────────────────────
  const TALK: [("in" | "out"), string][] = [["out", "Hello! Thank you for your interest in our courses. When is a good time to talk?"], ["in", "Hi, evenings are better. After 6."], ["out", "Noted. I will call you today at 6:30."], ["in", "Can you share the fee details?"], ["out", "Yes: the full fee, or three instalments. I am sending the outline as well."], ["in", "Thank you, I will talk to my family and tell you."]];
  let wa = 0;
  await put(WhatsAppMessage, [admin, ...sellers].flatMap((u) => openOf(u).slice(-5).flatMap((l, c) => {
    const chat = String(l.phone).replace(/\D/g, ""), n = r.int(2, TALK.length), end = ago(c).getTime();
    return TALK.slice(0, n).map(([direction, body], i) => { const at = new Date(end - (n - i) * r.int(4, 9) * MIN);
      return { _id: oid(), owner: u._id, ownerName: u.name, chat, phone: chat, key: chat.slice(-9), jid: `${chat}@s.whatsapp.net`, direction, body, messageId: `demo-${++wa}`, senderName: direction === "in" ? l.name : u.name, sentBy: direction === "out" ? u._id : null, sentByName: direction === "out" ? u.name : "", lead: l._id, read: direction === "out" || i < n - 1 || c > 1, at, createdAt: at }; });
  })));

  // ─── The team's days ─────────────────────────────────────────────────────────
  const days: Row[] = [], events: Row[] = [];
  for (const u of [admin, manager, ...sellers]) for (let d = 30; d >= 0; d--) {
    const open = ago(d); if (d > 0 && new Date(open.getTime() + tz).getUTCDay() === 0) continue;
    const minutes = d === 0 ? Math.min(180, Math.max(5, Math.floor((now.getTime() - open.getTime()) / MIN))) : r.int(240, 430);
    const last = new Date(Math.min(now.getTime(), open.getTime() + (minutes + 60) * MIN));
    days.push({ user: u._id, day: dayKey(open), activeMinutes: minutes, firstActiveAt: open, lastActiveAt: last, lastMinute: Math.floor(last.getTime() / MIN), createdAt: open });
    if (d < 10) {
      events.push({ user: u._id, kind: "sign", path: "/auth/login", label: "Signed in", detail: "Chrome on Windows", createdAt: open });
      for (const path of ["/leads", "/dashboard", "/reminders", "/calls"]) events.push({ user: u._id, kind: "page", path, label: `Opened ${path}`, seconds: r.int(30, 900), createdAt: new Date(Math.min(now.getTime(), open.getTime() + r.int(1, 90) * MIN)) });
    }
  }
  await put(ActivityDay, days); await put(ActivityEvent, events);
  await put(TeamMessage, teams.flatMap((t) => ["Good morning team, let's clear yesterday's follow-ups first.", "Two closes already today, well done!", "The new brochure is ready to share."].map((content, i) => ({ team: t._id, author: i === 1 ? t.members[0]!._id : t.leader._id, content, createdAt: ago(i) }))));
  // Their indexes too, before anybody is let in. (Some models declare one index twice, which init() reports; it is there either way.)
  await Promise.allSettled([Lead, Student, User, CallLog, WhatsAppMessage].map((m) => (m as Model<any>).init()));
  console.log(`Demo: ${leads.length} leads, ${students.length} students, ${logs.length} calls — all made up`);
}
