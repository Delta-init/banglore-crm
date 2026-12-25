import { Types } from "mongoose";
import { Lead } from "../models/Lead.js";
import { Student } from "../models/Student.js";
import { User } from "../models/User.js";
import type { IRole, NotCountedInSales } from "../types/index.js";

/*
 * A closed sale left out of every sales figure (2026-12-25, ported from the Sales CRM, itself from the Draw CRM): "only
 * that amount, only that closing".
 *
 * Marked on the lead (one close per lead: Student.leadId is unique), with who, when and why; copied onto each of its
 * payments and onto its enrolment, so every count leaves it out (utils/countedPayments.ts: COUNTED_PAYMENT,
 * COUNTED_PAYMENTS / COUNTED_TOTAL, COUNTED_STUDENT, COUNTED_LEAD / IS_COUNTED_CLOSE / COUNTED_STATUS) — revenue,
 * closings, the leaderboard, reports, team pages, exports, a person's lead stats, rewards. Nothing is deleted: the lead
 * stays "closed", its payments, the enrolment and finance's invoice stay as they are. This CRM has no commission and no
 * Sales Manager setting: only a Super Admin marks or unmarks.
 *
 * Finance marks one too (services/financeRefunds.ts): a close finance cancelled (a refund) is left out with
 * `source: "finance"` and its invoice number, and is counted again only when finance undoes the cancellation — never by
 * a person here. A person's mark is never touched by finance.
 */

export class NotCountedError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

type Who = { userId: string; role?: IRole | null };
type LeadLite = {
  _id: Types.ObjectId;
  notCountedInSales?: NotCountedInSales | null;
  payments?: { amount?: number }[];
  reporter?: Types.ObjectId | null;
  assignedTo?: Types.ObjectId | null;
};

const isSuperAdmin = (role?: IRole | null) => Boolean(role?.isSystemRole && role.roleName === "Super Admin");

/** A Super Admin — this CRM has no Sales Manager setting. */
export function mayMarkNotCounted(user: Who): boolean {
  return isSuperAdmin(user.role);
}

export interface NotCountedState {
  leadId: string;
  notCountedInSales: { at: string; byName: string; reason: string; source: "person" | "finance"; invoiceNumber: string } | null;
  /** What it held back: the lead's payments, in rupees. */
  amount: number;
}

async function stateOf(leadId: Types.ObjectId): Promise<NotCountedState> {
  const lead = await Lead.findById(leadId).select("notCountedInSales payments.amount").lean<LeadLite | null>();
  const nc = lead?.notCountedInSales;
  return {
    leadId: String(leadId),
    notCountedInSales: nc?.at
      ? {
          at: new Date(nc.at).toISOString(), byName: String(nc.byName ?? ""), reason: String(nc.reason ?? ""),
          source: nc.source === "finance" ? "finance" : "person", invoiceNumber: String(nc.invoiceNumber ?? ""),
        }
      : null,
    amount: Math.round((lead?.payments ?? []).reduce((n, p) => n + (Number(p.amount) || 0), 0) * 100) / 100,
  };
}

/**
 * Put the mark on the lead, its payments and its enrolment, once. `logBy` is who the lead's history names (every line
 * there needs a performer); none, and no line is written. False when it was marked already.
 */
async function applyMark(leadId: Types.ObjectId, studentId: Types.ObjectId, mark: NotCountedInSales, logBy: Types.ObjectId | null): Promise<boolean> {
  const done = await Lead.updateOne(
    { _id: leadId, "notCountedInSales.at": { $exists: false } },
    {
      $set: { notCountedInSales: mark, "payments.$[].notCounted": true },
      ...(logBy
        ? {
            $push: {
              activityLogs: {
                action: "sale_not_counted",
                description: `Sale left out of the sales figures: ${mark.reason}`.slice(0, 500),
                performedBy: logBy,
                createdAt: mark.at,
              },
            },
          }
        : {}),
    },
  );
  if (!done.modifiedCount) return false;
  await Student.updateOne({ _id: studentId }, { $set: { notCountedInSales: mark } });
  return true;
}

/** Take the mark off the lead, its payments and its enrolment. `only` limits it to a mark of that source. */
async function clearMark(leadId: Types.ObjectId, description: string, logBy: Types.ObjectId | null, only?: "finance"): Promise<boolean> {
  const done = await Lead.updateOne(
    { _id: leadId, "notCountedInSales.at": { $exists: true }, ...(only ? { "notCountedInSales.source": only } : {}) },
    {
      $unset: { notCountedInSales: "", "payments.$[].notCounted": "" },
      ...(logBy
        ? { $push: { activityLogs: { action: "sale_counted", description: description.slice(0, 500), performedBy: logBy, createdAt: new Date() } } }
        : {}),
    },
  );
  if (!done.modifiedCount) return false;
  await Student.updateOne({ leadId }, { $unset: { notCountedInSales: "" } });
  return true;
}

/** Leave a closed sale out of the sales figures. */
export async function markNotCounted(leadId: string, user: Who, reasonIn: string): Promise<NotCountedState> {
  if (!mayMarkNotCounted(user)) throw new NotCountedError("Only a Super Admin leaves a sale out of the sales", 403);
  if (!Types.ObjectId.isValid(leadId)) throw new NotCountedError("Lead not found", 404);
  const reason = String(reasonIn ?? "").trim().slice(0, 300);
  if (reason.length < 3) throw new NotCountedError("Say why it is not counted", 400);
  const id = new Types.ObjectId(leadId);
  const lead = await Lead.findById(id).select("notCountedInSales").lean<LeadLite | null>();
  if (!lead) throw new NotCountedError("Lead not found", 404);
  if (lead.notCountedInSales?.at) throw new NotCountedError("This sale is not counted already", 409);
  const student = await Student.findOne({ leadId: id }).select("_id").lean<{ _id: Types.ObjectId } | null>();
  if (!student) throw new NotCountedError("Only a closed sale (one with an enrolment) is left out of the sales", 409);

  const me = await User.findById(user.userId).select("name").lean<{ name?: string } | null>();
  const byId = new Types.ObjectId(user.userId);
  const mark: NotCountedInSales = { at: new Date(), byId, byName: String(me?.name ?? ""), reason, source: "person" };
  if (!(await applyMark(id, student._id, mark, byId))) throw new NotCountedError("This sale is not counted already", 409);
  return stateOf(id);
}

/** Count it again, as it was — not a close finance refunded: that one is counted again only by finance. */
export async function markCounted(leadId: string, user: Who): Promise<NotCountedState> {
  if (!mayMarkNotCounted(user)) throw new NotCountedError("Only a Super Admin counts a sale again", 403);
  if (!Types.ObjectId.isValid(leadId)) throw new NotCountedError("Lead not found", 404);
  const id = new Types.ObjectId(leadId);
  const lead = await Lead.findById(id).select("notCountedInSales").lean<LeadLite | null>();
  if (!lead) throw new NotCountedError("Lead not found", 404);
  if (!lead.notCountedInSales?.at) throw new NotCountedError("This sale is counted already", 409);
  if (lead.notCountedInSales.source === "finance") {
    throw new NotCountedError("Refunded in finance — it counts again only if finance undoes the cancellation", 409);
  }
  const me = await User.findById(user.userId).select("name").lean<{ name?: string } | null>();
  await clearMark(id, `Sale counted in the sales figures again${me?.name ? ` (by ${me.name})` : ""}`, new Types.ObjectId(user.userId));
  return stateOf(id);
}

/** Where a lead's close stands, and whether this person may change it — for the lead page. */
export async function notCountedStatus(leadId: string, user: Who): Promise<NotCountedState & { closed: boolean; mayMark: boolean }> {
  if (!Types.ObjectId.isValid(leadId)) throw new NotCountedError("Lead not found", 404);
  const id = new Types.ObjectId(leadId);
  if (!(await Lead.exists({ _id: id }))) throw new NotCountedError("Lead not found", 404);
  const [state, closed] = await Promise.all([stateOf(id), Student.exists({ leadId: id })]);
  return { ...state, closed: !!closed, mayMark: mayMarkNotCounted(user) };
}

/* ── Finance's refunds (services/financeRefunds.ts) ───────────────────────────────────────────────── */

/** Who the lead's history names for finance's doing: its reporter, else its closer (as course changes from finance do). */
async function systemActorOf(leadId: Types.ObjectId): Promise<Types.ObjectId | null> {
  const lead = await Lead.findById(leadId).select("reporter assignedTo").lean<LeadLite | null>();
  return lead?.reporter ?? lead?.assignedTo ?? null;
}

/**
 * A close finance cancelled (a refund): left out of the sales, by "Finance". "marked", or "kept" when the lead is marked
 * already (by a person, or by finance before) — a mark that is there is never changed — or "none" without a lead.
 */
export async function markRefundedInFinance(studentId: Types.ObjectId, invoiceNumber: string, why: string): Promise<"marked" | "kept" | "none"> {
  const student = await Student.findById(studentId).select("leadId").lean<{ _id: Types.ObjectId; leadId?: Types.ObjectId | null } | null>();
  if (!student?.leadId) return "none";
  const reason = `Refunded in finance · ${invoiceNumber}${why.trim() ? ` — ${why.trim()}` : ""}`.slice(0, 300);
  const mark: NotCountedInSales = { at: new Date(), byName: "Finance", reason, source: "finance", invoiceNumber };
  return (await applyMark(student.leadId, student._id, mark, await systemActorOf(student.leadId))) ? "marked" : "kept";
}

/** Finance undid the cancellation: its own mark comes off — never a person's. True when it did. */
export async function clearRefundedInFinance(leadId: Types.ObjectId, invoiceNumber: string): Promise<boolean> {
  return clearMark(leadId, `Counted in the sales figures again: finance undid the cancellation of ${invoiceNumber || "its invoice"}`, await systemActorOf(leadId), "finance");
}
