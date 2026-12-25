import { Schema } from "mongoose";

/* A close left out of the sales figures (2026-12-25, services/notCountedService.ts). */

/** Who left a close out of the sales figures, when and why — on the lead and its enrolment alike. */
export function notCountedSchema() {
  return new Schema(
    {
      at: { type: Date, required: true },
      byId: { type: Schema.Types.ObjectId, ref: "User" },
      byName: { type: String, default: "" },
      reason: { type: String, default: "", maxlength: 300 },
      /** "finance": a refund in finance marked it, and only finance's sync clears it (services/financeRefunds.ts). */
      source: { type: String, enum: ["person", "finance"] },
      /** Finance's invoice, when finance marked it. */
      invoiceNumber: { type: String },
    },
    { _id: false },
  );
}
