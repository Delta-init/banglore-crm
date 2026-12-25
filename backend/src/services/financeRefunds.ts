import { Types } from "mongoose";
import { Lead } from "../models/Lead.js";
import { Student } from "../models/Student.js";
import { env } from "../config/env.js";
import { isDemoChild } from "../demo/child.js";
import { fetchCancelledEnrolments, financeConfigured, type CancelledEnrolment } from "./financeClient.js";
import { clearRefundedInFinance, markRefundedInFinance } from "./notCountedService.js";

/*
 * Refunds from finance (the user, 2026-12-25: a refunded close must not count — not in the CRM's figures, not anywhere).
 * When finance cancels one of this CRM's enrolments (a refund), that close is marked "not counted in sales" here
 * (services/notCountedService.ts), by "Finance", with the invoice number and finance's reason; when finance undoes the
 * cancellation, that mark comes off. Finance is the only one who changes such a mark: a person here can't count it
 * again, and a mark a person made is never touched or cleared by this.
 *
 * Every finance organization this CRM sends to is asked for the invoices it has cancelled right now — one for
 * Bangalore, FINANCE_ORG_ID. Only this CRM's own closes are taken: an externalId that is a Student here, and a crm tag
 * of "banglore", or "delta" / none (finance's word for an older, untagged invoice). If any organization can't be asked, nothing is cleared that pass — a finance that is down
 * must never look like every cancellation undone. Run on the two-minute finance tick (leadPaymentDecisions.ts); safe to
 * run again: a mark that is there stays, one line in the log per change. FINANCE_REFUND_SYNC=false switches it off.
 */

/** The tag this CRM's closes carry in finance (services/studentService.ts buildHandoverPayload). */
const CRM_TAG = "banglore";
/** What finance calls an invoice from before it kept the tag (2026-12-25). */
const UNTAGGED = "delta";

export interface FinanceRefundsResult {
  off?: boolean;
  /** Closes marked not counted because finance cancelled them. */
  marked: number;
  /** Finance-made marks taken off because the cancellation was undone. */
  cleared: number;
  /** Organizations that couldn't be asked — nothing was cleared then. */
  failed: string[];
}

/** The finance organizations this CRM sends its closes to. */
const financeOrgs = (): string[] => [env.FINANCE_ORG_ID].filter((o) => !!o);

export async function syncFinanceRefunds(): Promise<FinanceRefundsResult> {
  const result: FinanceRefundsResult = { marked: 0, cleared: 0, failed: [] };
  if (!env.FINANCE_REFUND_SYNC || isDemoChild() || !financeConfigured()) return { ...result, off: true };

  // Every cancellation finance has, organization by organization.
  const items: CancelledEnrolment[] = [];
  for (const org of financeOrgs()) {
    try {
      items.push(...(await fetchCancelledEnrolments(org)));
    } catch (err) {
      result.failed.push(org);
      console.error(`[financeRefunds] cancellations couldn't be read from finance (${org}) — nothing changed for it:`, err instanceof Error ? err.message : err);
    }
  }

  // Only this CRM's closes.
  // Finance tags an untagged (older) invoice "delta", so "delta" or none is taken too — its id must be a Student here
  // either way (below). Another CRM's explicit tag ("remote", "draw") never is.
  const ours = items.filter((i) => Types.ObjectId.isValid(String(i.externalId ?? "")) && (i.crm == null || i.crm === CRM_TAG || i.crm === UNTAGGED));
  const students = ours.length
    ? await Student.find({ _id: { $in: ours.map((i) => new Types.ObjectId(i.externalId)) } }).select("_id").lean<{ _id: Types.ObjectId }[]>()
    : [];
  const here = new Set(students.map((s) => String(s._id)));
  const cancelled = new Map<string, CancelledEnrolment>();
  for (const i of ours) if (here.has(String(i.externalId))) cancelled.set(String(i.externalId), i);

  // Cancelled and not marked yet: marked. A mark already there — a person's, or finance's from before — stays.
  for (const [studentId, item] of cancelled) {
    const done = await markRefundedInFinance(new Types.ObjectId(studentId), String(item.invoiceNumber ?? ""), String(item.reason ?? ""));
    if (done === "marked") {
      result.marked++;
      console.log(`[financeRefunds] ${item.invoiceNumber} cancelled in finance — its close (student ${studentId}) is not counted in sales now`);
    }
  }

  // A mark finance made whose invoice is no longer cancelled: cleared — only when every organization answered.
  if (result.failed.length) return result;
  const marked = await Lead.find({ "notCountedInSales.source": "finance" })
    .select("_id notCountedInSales.invoiceNumber").lean<{ _id: Types.ObjectId; notCountedInSales?: { invoiceNumber?: string } }[]>();
  if (!marked.length) return result;
  const closes = await Student.find({ leadId: { $in: marked.map((l) => l._id) } }).select("_id leadId").lean<{ _id: Types.ObjectId; leadId: Types.ObjectId }[]>();
  const studentOf = new Map(closes.map((s) => [String(s.leadId), String(s._id)]));
  for (const lead of marked) {
    const studentId = studentOf.get(String(lead._id));
    if (studentId && cancelled.has(studentId)) continue;
    const invoice = String(lead.notCountedInSales?.invoiceNumber ?? "");
    if (await clearRefundedInFinance(lead._id, invoice)) {
      result.cleared++;
      console.log(`[financeRefunds] ${invoice || "an invoice"} no longer cancelled in finance — its close (lead ${String(lead._id)}) counts in sales again`);
    }
  }
  return result;
}
