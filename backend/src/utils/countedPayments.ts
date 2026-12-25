/*
 * Which of a lead's payments count — revenue, reports, team pages, exports, rewards (the user, 2026-11-25: Bangalore
 * "need finance approval also", as the Remote CRM since 2026-10-26: a balance payment from the CRM "shows as a request;
 * only once approved does it work, otherwise pending, not calculated"). A payment sent to finance as a balance payment
 * (`finance.externalId`) counts once finance approves it (`finance.state`, kept by leadPaymentDecisions.ts); pending or
 * rejected, it is shown on the lead and counted nowhere. Every other payment — taken at the close, or on the lead
 * before its close was in finance — counts as before. All of them rupees here, like everything this CRM records.
 */

/*
 * A close marked "not counted in sales" (2026-12-25, services/notCountedService.ts — by a Super Admin, or by finance's
 * refund, services/financeRefunds.ts) counts nowhere: the lead and its enrolment carry `notCountedInSales`, and each of
 * the lead's payments `notCounted` — both are checked, so a pipeline that kept only the payments still leaves it out.
 * Its closing goes too: COUNTED_STUDENT where closings are counted from enrolments, IS_COUNTED_CLOSE / COUNTED_STATUS /
 * COUNTED_LEAD where they are counted from leads.
 */

/** After `{ $unwind: "$payments" }`: only the payments that count. */
export const COUNTED_PAYMENT = {
  "payments.notCounted": { $ne: true },
  "notCountedInSales.at": { $exists: false },
  $or: [{ "payments.finance.externalId": { $exists: false } }, { "payments.finance.state": "approved" }],
};

/** A Student (a close) that counts: not marked "not counted in sales". */
export const COUNTED_STUDENT = { "notCountedInSales.at": { $exists: false } };

/** The same, on a Lead (the mark is kept on both). */
export const COUNTED_LEAD = COUNTED_STUDENT;

/** As an expression: the lead is a close that counts — where `{ $eq: ["$status", "closed"] }` took every close. */
export const IS_COUNTED_CLOSE = {
  $and: [{ $eq: ["$status", "closed"] }, { $eq: [{ $ifNull: ["$notCountedInSales.at", null] }, null] }],
};

/** A lead's status for a count by status: a close not counted in sales is "closed_not_counted" — in no closed count. */
export const COUNTED_STATUS = {
  $cond: [
    { $and: [{ $eq: ["$status", "closed"] }, { $ne: [{ $ifNull: ["$notCountedInSales.at", null] }, null] }] },
    "closed_not_counted",
    "$status",
  ],
};

/** A lead's payments that count, as an expression over its `payments` array. */
export const COUNTED_PAYMENTS = {
  $cond: [
    { $ifNull: ["$notCountedInSales.at", false] },
    [],
    {
      $filter: {
        input: { $ifNull: ["$payments", []] },
        as: "p",
        cond: {
          $and: [
            { $ne: ["$$p.notCounted", true] },
            { $or: [{ $eq: [{ $ifNull: ["$$p.finance.externalId", null] }, null] }, { $eq: ["$$p.finance.state", "approved"] }] },
          ],
        },
      },
    },
  ],
};

/** What a lead's payments that count add up to — where `{ $sum: "$payments.amount" }` summed the whole array. */
export const COUNTED_TOTAL = { $sum: { $map: { input: COUNTED_PAYMENTS, as: "p", in: "$$p.amount" } } };

/** The same rule, for a payment in hand. */
export function isCountedPayment(p: { notCounted?: boolean | null; finance?: { externalId?: string | null; state?: string | null } | null }): boolean {
  return p.notCounted !== true && (!p.finance?.externalId || p.finance.state === "approved");
}
