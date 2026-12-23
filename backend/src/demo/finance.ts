import { FinanceHandover } from "../models/FinanceHandover.js";
import { Lead } from "../models/Lead.js";
import { Student } from "../models/Student.js";
import type { BalanceFields, EnrolmentStatus } from "../services/financeClient.js";

/*
 * What finance would answer about the demo's enrolments (demo/inside.ts) — the demo has no finance to ask, and My
 * Enrolments and Balance payments show little without one. Worked out from the demo's own made-up records, so it
 * follows what a visitor changes. Used in the demo's process only.
 */
const DAY = 86_400_000;
const day = (d: Date) => d.toISOString().slice(0, 10);
const CS = [["Asha Pillai", "Bangalore 1"], ["Nikhil Rao", "Bangalore 1"], ["Sana Karim", "Bangalore 2"]] as const;

export async function demoStatuses(studentIds: string[]): Promise<(EnrolmentStatus & BalanceFields)[]> {
  const [handovers, students] = await Promise.all([
    FinanceHandover.find({ studentId: { $in: studentIds }, status: "sent" }).lean(),
    Student.find({ _id: { $in: studentIds } }).populate("course", "name").lean(),
  ]);
  const leads = new Map((await Lead.find({ _id: { $in: students.map((s) => s.leadId) } }).select("payments").lean()).map((l) => [String(l._id), l]));
  const handoverOf = new Map(handovers.map((h) => [String(h.studentId), h]));
  return students.flatMap((s) => {
    const h = handoverOf.get(String(s._id));
    if (!h) return [];
    const at = new Date(s.enrollmentDate ?? Date.now()), age = (Date.now() - at.getTime()) / DAY, course = (s.course as unknown as { name?: string } | null)?.name ?? "";
    const approved = h.approvalState === "approved", all = leads.get(String(s.leadId))?.payments ?? [];
    const counted = all.filter((p) => !p.finance?.externalId || p.finance.state === "approved");
    const minor = (n: number) => Math.round(n * 100), total = minor(s.totalFee ?? 0), paid = Math.min(total, minor(s.paidAmount ?? 0));
    const latest = counted.reduce((m, p) => Math.max(m, new Date(p.paidAt).getTime()), at.getTime());
    const [cs, team] = CS[parseInt(String(s._id).slice(-2), 16) % CS.length]!, welcomed = age > 3;
    return [{
      externalId: String(s._id), invoiceId: h.invoiceId ?? "", invoiceNumber: h.invoiceNumber ?? "", status: paid >= total ? "paid" : "partially_paid",
      approval: h.approvalState, returnedReason: h.returnedReason ?? "", issueDate: day(at), currency: "INR", totalMinor: total, amountPaidMinor: paid, balanceMinor: total - paid,
      course, nextDueOn: paid < total ? day(new Date(latest + 29 * DAY)) : "",
      payments: counted.map((p) => ({ amountMinor: minor(p.amount), paidOn: day(new Date(p.paidAt)), method: p.method ?? "cash" })),
      balancePayments: all.flatMap((p) => (p.finance?.externalId ? [{ externalId: p.finance.externalId, amountMinor: minor(p.amount), currency: "INR", method: p.finance.method, paidOn: day(new Date(p.paidAt)), status: p.finance.state ?? "pending" }] : [])),
      ...(approved ? {
        lms: { state: "created", courses: [course] },
        commission: { state: "sent", code: `STU-${String(s.enrollmentNumber).replace(/\D/g, "")}`, cs, team, live: true, onboarded: { done: welcomed, ...(welcomed ? { at: new Date(at.getTime() + 2 * DAY).toISOString(), by: cs } : {}) },
          bonus: s.hasBonus ? { state: welcomed ? "approved" : "pending", amount: s.bonusAmount, currency: "USD" } : { state: "none" } },
      } : {}),
    }];
  });
}
