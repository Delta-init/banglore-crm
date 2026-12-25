import type { Request } from "express";
import type { Document, Types } from "mongoose";
import type { DisplayCurrency } from "../utils/currencies.js";

// ─── Permission Actions ────────────────────────────────────────────────────────
export type PermissionAction = "view" | "create" | "edit" | "delete" | "approve" | "export";

export const LOST_REASONS = [
  "price_too_high",
  "not_interested",
  "competitor",
  "unresponsive",
  "budget_issue",
  "wrong_timing",
  "not_enquired",
  "other",
] as const;
export type LostReason = (typeof LOST_REASONS)[number];

/** What each reason is called on screen. */
export const LOST_REASON_LABELS: Record<LostReason, string> = {
  price_too_high: "Price too high",
  not_interested: "Not interested",
  competitor: "Went to a competitor",
  unresponsive: "Unresponsive",
  budget_issue: "Budget issue",
  wrong_timing: "Wrong timing",
  not_enquired: "Not enquired",
  other: "Other",
};

export interface ModulePermissions {
  view: boolean;
  create: boolean;
  edit: boolean;
  delete: boolean;
  approve: boolean;
  export: boolean;
}

// All available modules in the CRM
export const CRM_MODULES = [
  "dashboard",
  "users",
  "roles",
  "leads",
  "teams",
  "courses",
  "reminders",
  "reports",
  "settings",
  "students",
  "tracker",
  /*
   * A counsellor's own sales and what finance made of them (My Enrolments).
   * Its own module, not "students": seeing your own sales is not the same
   * grant as seeing the whole student list. Correcting one finance sent back
   * is "edit" here.
   */
  "enrolments",
  /*
   * Balance payments (2026-10-13): part-paid closes, each person's own, a team
   * leader's teams', everyone's for a Super Admin. View sees
   * the page, create records a payment for finance. Open by default.
   */
  "balancePayments",
  /*
   * Mentors (2026-10-17, as in Draw): the mentor calendar from the LMS — view it, create books time with a mentor,
   * edit changes a booking, delete cancels one. Open to everyone by default.
   */
  "mentors",
  /*
   * WhatsApp (2026-10-27, as in the Sales CRM): each person links their own WhatsApp and chats with their leads. View
   * reads the chats (their own; a team leader their team's; everyone's for those above), create links a WhatsApp,
   * sends, links a chat to a lead or makes a lead of it. Open to every role by default.
   */
  "whatsapp",
] as const;

export type CrmModule = (typeof CRM_MODULES)[number];

/**
 * What a role holds on a module it has never been given a value for. Balance
 * payments (2026-10-13) is open to every role until its box is unticked; every
 * other module starts with nothing.
 */
export const OPEN_BY_DEFAULT: Partial<Record<CrmModule, Partial<ModulePermissions>>> = {
  balancePayments: { view: true, create: true },
  mentors: { view: true, create: true, edit: true, delete: true },
  whatsapp: { view: true, create: true },
};

export type PermissionsMap = {
  [K in CrmModule]?: ModulePermissions;
};

// ─── Role ─────────────────────────────────────────────────────────────────────
export interface IRole extends Document {
  _id: Types.ObjectId;
  roleName: string;
  description?: string;
  permissions: PermissionsMap;
  isSystemRole: boolean;
  createdAt: Date;
  updatedAt: Date;
}

// ─── User ─────────────────────────────────────────────────────────────────────
export interface IUser extends Document {
  _id: Types.ObjectId;
  name: string;
  email: string;
  /** The currency they see amounts in (Settings → Currency), on every device; null when never picked. */
  currency?: DisplayCurrency | null;
  /** When it was picked. */
  currencyAt?: Date | null;
  password: string;
  role: Types.ObjectId | IRole;
  designation?: string;
  extension?: string;        // 3CX phone extension number e.g. "101"
  status: "active" | "inactive";
  createdAt: Date;
  updatedAt: Date;
  comparePassword(candidatePassword: string): Promise<boolean>;
}

// ─── Auth ─────────────────────────────────────────────────────────────────────
export interface JwtPayload {
  userId: string;
  email: string;
  roleId: string;
  /** Set on an Impersonate token: the Super Admin who is viewing as this person (2026-12-12, for the activity log). */
  impersonatedBy?: string;
}

export interface AuthenticatedRequest extends Request {
  user?: {
    userId: string;
    email: string;
    roleId: string;
    role?: IRole;
    /** The Super Admin impersonating this person, when it is an Impersonate token — their doings aren't this person's. */
    impersonatedBy?: string;
  };
}

// ─── API Response ─────────────────────────────────────────────────────────────
export interface ApiResponse<T = unknown> {
  success: boolean;
  message: string;
  data?: T;
  errors?: unknown;
  pagination?: PaginationMeta;
}

export interface PaginationMeta {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
}

export interface PaginationQuery {
  page?: string;
  limit?: string;
  search?: string;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  status?: string;
  role?: string;
  isSystemRole?: string;
  team?: string;
}

// ─── Team ─────────────────────────────────────────────────────────────────────
export interface ITeamSettings {
  autoAssign: boolean;
  splitMode: "round_robin" | "equal_load";
  splitStrategy?: "scheduled" | "live"; // scheduled = daily batch at splitTime(s); live = assign instantly on arrival
  roundRobinIndex: number;
  includedMembers: Types.Array<Types.ObjectId | IUser>;
  splitTime?: string | null;           // legacy single "HH:mm" IST (mirror of splitTimes[0])
  splitTimes?: string[];               // multiple daily "HH:mm" IST split times
  sourceExclusions?: Map<string, string[]>; // userId → sources never auto-assigned to them
  roundRobinStartDate?: Date | null;   // count leads from this date for fair round-robin
  lastSplitAt?: Date | null;           // cron dedup — last time scheduled split ran
}

export interface IAbsentToday {
  userId: Types.ObjectId | IUser;
  date: Date;  // midnight UTC of the IST calendar day
}

export interface ITeam extends Document {
  _id: Types.ObjectId;
  name: string;
  description?: string;
  leaders: Types.Array<Types.ObjectId | IUser>;
  members: Types.Array<Types.ObjectId | IUser>;
  status: "active" | "inactive";
  inactiveMembers: Types.Array<Types.ObjectId | IUser>;
  absentToday: Types.Array<IAbsentToday>;
  settings: ITeamSettings;
  createdAt: Date;
  updatedAt: Date;
}

export interface TeamFilters {
  search?: string;
  status?: string;
  page?: string;
  limit?: string;
}

// ─── Course ───────────────────────────────────────────────────────────────────
export interface ICourse extends Document {
  _id: Types.ObjectId;
  name: string;
  description?: string;
  amount: number;
  status: "active" | "inactive";
  /** The bonus a client gets with it, in INR; 0 for none. A new close starts from it. */
  bonusAmount?: number;
  /** The catalogue item this course is in Delta Finance, once mapped. */
  financeItemId?: string | null;
  /** The SAC code this course is billed under, for GST invoices. */
  hsnSac?: string;
  /** Which course this is in the LMS — the first of `lmsCourseSlugs`. Blank means not mapped. */
  lmsCourseSlug?: string;
  /** Every LMS course it opens, in order (a bundle opens more than one). */
  lmsCourseSlugs?: string[];
  createdAt: Date;
  updatedAt: Date;
}

// ─── Lead ──────────────────────────────────────────────────────────────────────
export type LeadStatus = "new" | "assigned" | "pending_response" | "followup" | "closed" | "lost" | "not_connected" | "mia" | "repeated" | "callback" | "cnc" | "booking" | "partialbooking" | "language_barrier";

export type InitialLeadResponse = "very_interested" | "not_interested" | "let_me_think";
export type PrimaryConcern      = "risk" | "price" | "time" | "trust" | "exact_concern";
export type FollowupStrategyType = "risk_based" | "price_based" | "time_based" | "trust_based";

export type ActivityAction =
  | "lead_created"
  | "lead_updated"
  | "status_changed"
  | "lead_assigned"
  | "team_assigned"
  | "note_added"
  | "note_updated"
  | "note_deleted"
  | "lead_transferred"
  // A closed sale left out of the sales figures, and counted again (services/notCountedService.ts, 2026-12-25).
  | "sale_not_counted"
  | "sale_counted";

/**
 * A closed sale left out of every sales figure (2026-12-25): who, when and why. Set by services/notCountedService.ts —
 * by a Super Admin, or (`source` "finance") by finance's refund, services/financeRefunds.ts.
 */
export interface NotCountedInSales {
  at: Date;
  byId?: Types.ObjectId;
  byName: string;
  reason: string;
  source?: "person" | "finance";
  invoiceNumber?: string;
}

export interface ILeadNote {
  _id: Types.ObjectId;
  content: string;
  author: Types.ObjectId | IUser;
  createdAt: Date;
  updatedAt: Date;
}

export interface IPayment {
  _id: Types.ObjectId;
  amount: number;
  /** Its sale is left out of the sales figures (copy of the lead's notCountedInSales, so payment-only pipelines see it). */
  notCounted?: boolean;
  note?: string;
  paidAt: Date;
  addedBy: Types.ObjectId | IUser;
  /** How it was paid and its receipt (2026-10-23); absent on payments from before. */
  method?: EnrolmentPaymentMethod;
  receipt?: { name?: string; url: string; key: string; size?: number; mimeType?: string; uploadedAt?: Date };
  /**
   * Sent to finance as a balance payment (2026-10-23), and finance's decision on it (2026-10-26): it counts — revenue,
   * leaderboard, reports — only once approved (utils/countedPayments.ts); `state` is kept by leadPaymentDecisions.ts.
   */
  finance?: { externalId: string; method: string; sentAt: Date; state?: "pending" | "approved" | "rejected"; decidedAt?: Date; reason?: string };
  createdAt?: Date;
  updatedAt?: Date;
}

export interface IReminder {
  _id: Types.ObjectId;
  title?: string;
  note?: string;
  remindAt: Date;
  createdBy: Types.ObjectId | IUser;
  isDone: boolean;
  /** Set when the server sends the on-time push/socket notification */
  notifiedAt?: Date;
  /** Set when the server sends the 30-min advance-warning notification */
  warnedAt?: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface IActivityLog {
  _id: Types.ObjectId;
  action: ActivityAction;
  description: string;
  performedBy: Types.ObjectId | IUser;
  changes?: Record<string, { from: unknown; to: unknown }>;
  createdAt: Date;
}

export interface ILead extends Document {
  _id: Types.ObjectId;
  name: string;
  email?: string;
  phone: string;
  hasWhatsapp?: boolean;
  source?: string;
  status: LeadStatus;
  course?: Types.ObjectId | ICourse;
  assignedTo?: Types.ObjectId | IUser;
  assignedAt?: Date | null;
  /** The first created date, once the lead came in again (createdAt then moves to that day, 2026-10-23). */
  originalCreatedAt?: Date | null;
  /** Times the number came in again after the first, and the last time. */
  repeatCount?: number;
  lastRepeatAt?: Date | null;
  team?: Types.ObjectId | ITeam;
  reporter: Types.ObjectId | IUser;
  notes: Types.DocumentArray<ILeadNote & Document>;
  reminders: Types.DocumentArray<IReminder & Document>;
  payments: Types.DocumentArray<IPayment & Document>;
  /** Its close is left out of every sales figure (2026-12-25) — services/notCountedService.ts. */
  notCountedInSales?: NotCountedInSales;
  activityLogs: Types.DocumentArray<IActivityLog & Document>;
  platform?: string;
  campaign?: string;
  callNotConnected: number;
  callCount: number;
  lastCallAt?: Date | null;
  firstContactTime?: Date | null;
  initialLeadResponse?: InitialLeadResponse | null;
  primaryConcern?: PrimaryConcern | null;
  followupStrategyType?: FollowupStrategyType | null;
  sellingAmount?: number | null;
  /** Why the lead was lost. Set when the status becomes "lost", cleared when it leaves. */
  lostReason?: LostReason | null;
  lostNotes?: string | null;
  // Legacy import fields
  leadReceivedTime?: string | null;
  exactConcern?: string | null;
  demoScheduled?: boolean | null;
  demoAttended?: boolean | null;
  lastFollowupDate?: Date | null;
  comments?: string | null;
  closedAt?: Date | null;   // set when status transitions into booking/partialbooking/closed
  createdAt: Date;
  updatedAt: Date;
}

export interface LeadFilters {
  status?: LeadStatus;
  /** Narrow lost leads to one reason. Meaningless on any other status. */
  lostReason?: LostReason;
  assignedTo?: string;
  team?: string;
  reporter?: string;
  course?: string;
  source?: string;
  search?: string;
  /** ISO date string – filter leads created on or after this date (inclusive) */
  dateFrom?: string;
  /** ISO date string – filter leads created on or before this date (inclusive, end of day) */
  dateTo?: string;
  /** ISO date string – filter leads SPLIT/assigned (assignedAt) on or after this date */
  splitDateFrom?: string;
  /** ISO date string – filter leads SPLIT/assigned (assignedAt) on or before this date */
  splitDateTo?: string;
  /** "true" | "false" as a query string; anything else means no filter. */
  demoScheduled?: string;
  demoAttended?: string;
  /** ISO date — last follow-up on or after this day */
  followupFrom?: string;
  /** ISO date — last follow-up on or before this day */
  followupTo?: string;
  /** "true": only leads that came in again (repeatCount ≥ 1, 2026-10-23). */
  cameAgain?: string;
  page?: string;
  limit?: string;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
}

export interface LeadStats {
  total: number;
  new: number;
  assigned: number;
  pending_response: number;
  followup: number;
  closed: number;
  lost: number;
  not_connected: number;
  mia: number;
  repeated: number;
  callback: number;
  cnc: number;
  /** 2026-12-14: closed out — no shared language with the lead. */
  language_barrier: number;
}

// ─── Enrolment (the close) ────────────────────────────────────────────────────
/**
 * What a course is taught in — the fixed list finance and the LMS already
 * spell this way, so enrolments can be counted by language across CRMs.
 */
export const ENROLMENT_LANGUAGES = ["English", "Malayalam", "Hindi/Urdu", "Tamil"] as const;
export type EnrolmentLanguage = (typeof ENROLMENT_LANGUAGES)[number];

/**
 * How the money was taken at the close — the same eight finance accepts,
 * spelled the way finance spells them (sent straight into its
 * `declaredPaymentMethod`).
 */
export const ENROLMENT_PAYMENT_METHODS = [
  "cash",
  "bank_transfer",
  "cheque",
  "card",
  // The card machine at the desk (the owner, 2026-11-13) — beside Card, and treated as Card is.
  "pos",
  "easebuzz_emi",
  "tabby",
  // Tabby's DGO account (the user, 2026-11-18) — its own method beside Tabby, an AED payment like it.
  "tabby_dgo",
  "tamara",
  // Tamara's Saudi account (the user, 2026-11-17) — its own method beside Tamara, an AED payment like it.
  "tamara_ksa",
  // Miles Wallet (the user, 2026-12-08) — its own method, a plain AED payment.
  "miles_wallet",
  "billexpro",
  // Rupees into the INR account (the user, 2026-10-13) — finance's "INR Bank Account".
  "inr_bank_account",
  // Razorpay pays out in rupees (the owner, 2026-11-13) — treated as INR Transfer is.
  "razorpay",
] as const;
export type EnrolmentPaymentMethod = (typeof ENROLMENT_PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<EnrolmentPaymentMethod, string> = {
  cash: "Cash",
  bank_transfer: "Bank Transfer",
  cheque: "Cheque",
  card: "Card",
  pos: "POS",
  easebuzz_emi: "Easebuzz EMI",
  tabby: "Tabby",
  tabby_dgo: "Tabby DGO",
  tamara: "Tamara",
  tamara_ksa: "Tamara KSA",
  miles_wallet: "Miles Wallet",
  billexpro: "BillExPro",
  inr_bank_account: "INR Transfer",
  razorpay: "Razorpay",
};

/**
 * The currency this CRM's fees and payments are in. Banglore's finance
 * organisation keeps its books in INR, so every amount goes to finance as INR
 * with no conversion — there is no per-payment currency here.
 */
export const BASE_CURRENCY = "INR";

/** A file kept in object storage, as the enrolment records it. */
export interface StoredFile {
  name: string;
  url: string;
  key: string;
  size?: number;
  mimeType?: string;
  uploadedAt?: Date;
}

/** One payment taken at the close: how, how much (INR), when, and its receipt. */
export interface IStudentPayment {
  method: EnrolmentPaymentMethod;
  amount: number;
  receipt: StoredFile;
  paidAt: Date;
  /** The money already on the lead before the close, as one payment. */
  collectedBefore?: boolean;
  /**
   * A payment handed over in dirhams (the user, 2026-10-13: INR by default, AED
   * pickable): the AED and the rate it was converted at — `rate` INR for 1 AED.
   * `amount` above is the INR it came to. Sent to finance as its `original`.
   */
  original?: { currency: "AED"; amount: number; rate: number };
}

// ─── Student ───────────────────────────────────────────────────────────────────
export interface IStudent extends Document {
  _id: Types.ObjectId;
  /** The close is left out of every sales figure (2026-12-25) — services/notCountedService.ts. */
  notCountedInSales?: NotCountedInSales;
  enrollmentNumber: string;
  name: string;
  phone?: string;
  email?: string;
  course?: Types.ObjectId | ICourse;
  team?: Types.ObjectId | ITeam;
  assignedTo?: Types.ObjectId | IUser;
  leadId: Types.ObjectId | ILead;
  initialLeadResponse?: InitialLeadResponse | null;
  primaryConcern?: PrimaryConcern | null;
  followupStrategyType?: FollowupStrategyType | null;
  demoScheduled: boolean;
  demoAttended: boolean;
  firstContactTime?: Date | null;
  lastFollowupDate?: Date | null;
  enrollmentDate: Date;
  feeStatus: "paid" | "partial" | "pending";
  totalFee: number;
  paidAmount: number;
  pendingAmount: number;
  /** Finance's ids of the approved balance payments already added to `paidAmount` — each once. */
  balanceApplied?: string[];
  status: "active" | "inactive" | "graduated" | "dropped";
  notes?: string;
  /** What the course is taught in, taken at the close. */
  language?: EnrolmentLanguage;
  /** How the money was taken at the close (the first payment's). */
  paymentMethod?: EnrolmentPaymentMethod;
  /** Proof the money was taken (the first payment's), handed on to finance. */
  paymentReceipt?: StoredFile | null;
  /** Each payment taken at the close; they add up to paidAmount. Absent on enrolments from before. */
  payments?: IStudentPayment[];
  /** Whether a bonus was given at the close — unset on enrolments from before it was asked. */
  hasBonus?: boolean | null;
  /** The bonus, in INR; 0 when none. Never part of the balance. */
  bonusAmount?: number;
  /** Where this enrolment ended up in Delta Finance, once handed over. */
  financeInvoiceId?: string | null;
  financeInvoiceNumber?: string | null;
  financeSyncedAt?: Date | null;
  /** Course changes asked of finance after it approved the enrolment (2026-11-23) — courseChangeService.ts. */
  courseChanges?: ICourseChange[];
  /** When a course change was last sent to finance — looked for in finance's answer until nothing is open. */
  courseChangeAskedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** A course change asked of finance for an approved enrolment, and what finance made of it (2026-11-23). */
export interface ICourseChange {
  externalId: string;
  /** Null for one taken from finance whose course isn't a course here. */
  courseId: Types.ObjectId | null;
  courseName: string;
  /** The new fee, in INR like every fee here. */
  fee: number;
  reason: string;
  status: "pending" | "approved" | "rejected";
  requestedBy?: { id?: Types.ObjectId | null; name?: string };
  requestedAt: Date;
  decidedBy?: string;
  decidedAt?: Date;
  note?: string;
  rejectReason?: string;
  appliedAt?: Date;
}

export interface ParsedLead {
  name: string;
  email?: string;
  phone: string;
  source?: string;
  notes?: string;
}

export interface ExcelParseResult {
  valid: ParsedLead[];
  invalid: { row: number; data: Record<string, unknown>; errors: string[] }[];
  /** Rows whose number is already a lead: that lead came in again (2026-10-23) — handed back, not created. */
  repeats?: { row: number; leadId: string; phone: string; source?: string }[];
}

export interface AutoAssignResult {
  assigned: number;
  results: { leadId: string; assignedTo: string }[];
}

/** Active minutes per person per India day (2026-12-16, from the Sales CRM). */
export interface IActivityDay {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  /** "YYYY-MM-DD" in Asia/Kolkata. */
  day: string;
  activeMinutes: number;
  firstActiveAt: Date | null;
  lastActiveAt: Date | null;
  /** Epoch minute last counted: one active minute per minute, however many tabs are open. */
  lastMinute: number;
  createdAt: Date;
}
