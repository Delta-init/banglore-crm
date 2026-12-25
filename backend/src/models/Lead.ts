import { handOverOnAssign } from "./leadHandOver.js";
import mongoose, { Schema } from "mongoose";
import { notCountedSchema } from "./notCountedSchema.js";
import { ENROLMENT_PAYMENT_METHODS, type ILead, type ILeadNote, type IActivityLog, type IReminder, type IPayment } from "../types/index.js";

// ─── Note Sub-Schema ──────────────────────────────────────────────────────────
const leadNoteSchema = new Schema<ILeadNote & { createdAt: Date; updatedAt: Date }>(
  {
    content: {
      type: String,
      required: [true, "Note content is required"],
      trim: true,
      maxlength: [2000, "Note cannot exceed 2000 characters"],
    },
    author: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Note author is required"],
    },
  },
  {
    timestamps: true,
    _id: true,
  }
);

// ─── Activity Log Sub-Schema ──────────────────────────────────────────────────
const activityLogSchema = new Schema<IActivityLog>(
  {
    action: {
      type: String,
      required: true,
      enum: [
        "lead_created",
        "lead_updated",
        "status_changed",
        "lead_assigned",
        "team_assigned",
        "note_added",
        "note_updated",
        "note_deleted",
        // A person's leads transferred to someone else (Users page, 2026-11-10), and undone.
        "lead_transferred",
        // A closed sale left out of the sales figures, and counted again (2026-12-25).
        "sale_not_counted",
        "sale_counted",
      ],
    },
    description: {
      type: String,
      required: true,
      trim: true,
      maxlength: [500, "Description cannot exceed 500 characters"],
    },
    performedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    changes: {
      type: Schema.Types.Mixed,
      default: undefined,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: true, timestamps: false }
);

// ─── Reminder Sub-Schema ──────────────────────────────────────────────────────
const reminderSchema = new Schema<IReminder>(
  {
    title: {
      type: String,
      trim: true,
      maxlength: [200, "Title cannot exceed 200 characters"],
    },
    note: {
      type: String,
      trim: true,
      maxlength: [1000, "Note cannot exceed 1000 characters"],
    },
    remindAt: {
      type: Date,
      required: [true, "Reminder date/time is required"],
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    isDone: {
      type: Boolean,
      default: false,
    },
    // Stamped by the server scheduler once the on-time push is sent
    notifiedAt: {
      type: Date,
      default: null,
    },
    // Stamped by the server scheduler once the 30-min warning push is sent
    warnedAt: {
      type: Date,
      default: null,
    },
  },
  { _id: true, timestamps: true }
);

// ─── Payment Sub-Schema ───────────────────────────────────────────────────────
const paymentSchema = new Schema<IPayment>(
  {
    amount: {
      type: Number,
      required: [true, "Payment amount is required"],
      min: [0, "Amount cannot be negative"],
    },
    note: {
      type: String,
      trim: true,
      maxlength: [500, "Note cannot exceed 500 characters"],
    },
    paidAt: {
      type: Date,
      required: [true, "Payment date is required"],
      default: Date.now,
    },
    addedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    /** Its sale is left out of the sales figures (2026-12-25) — the lead's notCountedInSales, copied here. */
    notCounted: { type: Boolean },
    /**
     * How it was paid and its receipt (the user, 2026-10-23: "the same as the
     * closing time — the payment upload"), asked whenever a payment is added
     * here. The close takes each one over as a payment of its own, method and
     * receipt filled in. Absent on payments from before.
     */
    method: { type: String, enum: ENROLMENT_PAYMENT_METHODS },
    receipt: {
      type: new Schema({
        name: { type: String },
        url: { type: String, required: true },
        key: { type: String, required: true },
        size: { type: Number },
        mimeType: { type: String },
        uploadedAt: { type: Date },
      }, { _id: false }),
      default: undefined,
    },
    /**
     * Sent to finance as a balance payment (the user, 2026-11-25, as in the
     * Remote CRM since 2026-10-23): a payment after the close only counts once
     * finance has it — on the invoice and in the LMS's access. `externalId` is
     * the one finance knows it by ("bp-…"); what became of it is asked of finance.
     */
    finance: {
      type: new Schema({
        externalId: { type: String, required: true },
        method: { type: String, required: true },
        sentAt: { type: Date, required: true },
        /** Finance's decision: only an approved one counts (utils/countedPayments.ts); kept by leadPaymentDecisions.ts. */
        state: { type: String, enum: ["pending", "approved", "rejected"], default: "pending" },
        decidedAt: { type: Date },
        reason: { type: String },
      }, { _id: false }),
      default: undefined,
    },
  },
  { _id: true, timestamps: true }
);

// ─── Lead Schema ──────────────────────────────────────────────────────────────
const leadSchema = new Schema<ILead>(
  {
    name: {
      type: String,
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      match: [/^\S+@\S+\.\S+$/, "Please provide a valid email"],
    },
    phone: {
      type: String,
      required: [true, "Phone is required"],
      trim: true,
    },
    hasWhatsapp: {
      type: Boolean,
      default: true,
    },
    source: {
      type: String,
      trim: true,
      maxlength: [100, "Source cannot exceed 100 characters"],
    },
    course: {
      type: Schema.Types.ObjectId,
      ref: "Course",
      default: null,
    },
    status: {
      type: String,
      // language_barrier (2026-12-14): closed out like lost / mia / cnc — no shared language with the lead
      enum: ["new", "assigned", "pending_response", "followup", "closed", "lost", "not_connected", "mia", "repeated", "callback", "cnc", "booking", "partialbooking", "language_barrier"],
      default: "new",
    },
    /**
     * Why a lead was lost, recorded at the moment it is marked lost.
     *
     * Required by the controller rather than the schema: a lead that has never
     * been lost has no reason, and making the field required would refuse every
     * lead that is still open.
     */
    lostReason: {
      type: String,
      enum: [
        "price_too_high",
        "not_interested",
        "competitor",
        "unresponsive",
        "budget_issue",
        "wrong_timing",
        "not_enquired",
        "other",
      ],
      default: null,
    },
    lostNotes: {
      type: String,
      default: null,
      trim: true,
    },
    assignedTo: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    assignedAt: {
      type: Date,
      default: null,
    },
    closedAt: {
      type: Date,
      default: null,
    },
    // Declared so it can change: a lead handed to someone takes the hand-over time as its created date
    // (leadHandOver.ts, 2026-11-10). Still set on create by timestamps.
    createdAt: { type: Date },
    // The first created date, kept once when the lead comes in again and starts over as today's (2026-10-23).
    originalCreatedAt: { type: Date, default: undefined },
    // How many times this number came in again after the first, and when last (repeatEnquiryService.ts).
    repeatCount: { type: Number, default: 0 },
    lastRepeatAt: { type: Date, default: null },
    team: {
      type: Schema.Types.ObjectId,
      ref: "Team",
      default: null,
    },
    reporter: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Reporter is required"],
    },
    notes: {
      type: [leadNoteSchema],
      default: [],
    },
    reminders: {
      type: [reminderSchema],
      default: [],
    },
    payments: {
      type: [paymentSchema],
      default: [],
    },
    /**
     * Its close is left out of every sales figure — revenue, closings, the leaderboard, reports, team pages, exports,
     * rewards (2026-12-25) — with who, when and why; `source` "finance" when finance's refund put it there
     * (services/financeRefunds.ts). The sale, its payments and finance stay as they are.
     */
    notCountedInSales: {
      type: notCountedSchema(),
      default: undefined,
    },
    activityLogs: {
      type: [activityLogSchema],
      default: [],
    },
    platform: {
      type: String,
      trim: true,
      maxlength: [50, "Platform cannot exceed 50 characters"],
    },
    campaign: {
      type: String,
      trim: true,
      maxlength: [200, "Campaign cannot exceed 200 characters"],
    },
    callNotConnected: {
      type: Number,
      default: 0,
      min: [0, "Call not connected count cannot be negative"],
    },
    callCount: {
      type: Number,
      default: 0,
      min: [0, "Call count cannot be negative"],
    },
    // Time the most recent call to this lead was initiated (auto-set when a
    // CallLog is created for the lead). Null until the first call is logged.
    lastCallAt: {
      type: Date,
      default: null,
    },
    firstContactTime: {
      type: Date,
      default: null,
    },
    initialLeadResponse: {
      type: String,
      enum: ["very_interested", "not_interested", "let_me_think", null],
      default: null,
    },
    primaryConcern: {
      type: String,
      enum: ["risk", "price", "time", "trust", "exact_concern", null],
      default: null,
    },
    followupStrategyType: {
      type: String,
      enum: ["risk_based", "price_based", "time_based", "trust_based", null],
      default: null,
    },
    sellingAmount: {
      type: Number,
      default: null,
      min: [0, "Selling amount cannot be negative"],
    },
    // ─── Legacy import fields ──────────────────────────────────────────────────
    leadReceivedTime: {
      type: String,
      trim: true,
      maxlength: [50, "Lead received time cannot exceed 50 characters"],
      default: null,
    },
    exactConcern: {
      type: String,
      trim: true,
      maxlength: [1000, "Exact concern cannot exceed 1000 characters"],
      default: null,
    },
    demoScheduled: {
      type: Boolean,
      default: null,
    },
    demoAttended: {
      type: Boolean,
      default: null,
    },
    lastFollowupDate: {
      type: Date,
      default: null,
    },
    comments: {
      type: String,
      trim: true,
      maxlength: [2000, "Comments cannot exceed 2000 characters"],
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

leadSchema.index({ course: 1 });

// Sparse unique index on email (allows multiple nulls)
leadSchema.index({ email: 1 });
leadSchema.index({ status: 1 });
leadSchema.index({ closedAt: 1 });
leadSchema.index({ assignedTo: 1 });
leadSchema.index({ team: 1 });
leadSchema.index({ reporter: 1 });
leadSchema.index({ createdAt: -1 });

// A lead given to someone is new for them (2026-11-10, as in the other CRMs).
handOverOnAssign(leadSchema);

export const Lead = mongoose.model<ILead>("Lead", leadSchema);
