import type { User } from "@/types";
import type { Course } from "@/types/course";
import type { Team } from "@/types/team";
import type { InitialLeadResponse, PrimaryConcern, FollowupStrategyType } from "@/types/lead";

export type StudentStatus  = "active" | "inactive" | "graduated" | "dropped";
export type FeeStatus      = "paid" | "partial" | "pending";

export interface Student {
  _id: string;
  enrollmentNumber: string;
  name: string;
  phone?: string;
  email?: string;
  course?: Course | string | null;
  team?:   Team   | string | null;
  assignedTo?: User | string | null;
  leadId?: { _id: string; name: string; phone?: string; status: string } | string | null;

  initialLeadResponse?:  InitialLeadResponse  | null;
  primaryConcern?:       PrimaryConcern        | null;
  followupStrategyType?: FollowupStrategyType  | null;
  demoScheduled: boolean;
  demoAttended:  boolean;
  firstContactTime?: string | null;
  lastFollowupDate?: string | null;

  enrollmentDate: string;
  feeStatus:      FeeStatus;
  totalFee:       number;
  paidAmount:     number;
  pendingAmount:  number;
  status:         StudentStatus;
  notes?: string;
  /** Taken at the close, and required there. Absent on older enrolments. */
  language?: string;
  paymentMethod?: string;
  paymentReceipt?: { name: string; url: string; key: string; size?: number; mimeType?: string } | null;
  /** Each payment taken at the close, when the client paid in more than one way. Absent on older enrolments. */
  payments?: StudentPayment[];
  /** Whether a bonus was given at the close. Absent on enrolments from before it was asked. */
  hasBonus?: boolean | null;
  /** The bonus, in INR like the fee; 0 when none. Never part of the balance. */
  bonusAmount?: number;
  /** The invoice it became in finance, once delivered. */
  financeInvoiceNumber?: string | null;
  /** Course changes asked of finance after it approved the enrolment (2026-11-23), oldest first. */
  courseChanges?: CourseChange[];
  createdAt: string;
  updatedAt: string;
}

/**
 * A course change asked of finance once it approved the enrolment (2026-11-23): the new course and fee, why, and what
 * finance made of it. Approved, the enrolment and the lead move to it; rejected, `rejectReason` says why.
 */
export interface CourseChange {
  externalId: string;
  /** Null for one taken from finance whose course isn't a course here. */
  courseId: string | null;
  courseName: string;
  /** In INR, like every fee here. */
  fee: number;
  reason: string;
  status: "pending" | "approved" | "rejected";
  requestedBy?: { id?: string | null; name?: string };
  requestedAt: string;
  decidedBy?: string;
  decidedAt?: string;
  note?: string;
  rejectReason?: string;
  appliedAt?: string;
}

export interface StudentFilters {
  search?: string;
  status?: string;
  feeStatus?: string;
  course?: string;
  team?: string;
  assignedTo?: string;
  initialLeadResponse?: string;
  primaryConcern?: string;
  followupStrategyType?: string;
  demoScheduled?: string;
  demoAttended?: string;
  enrollmentFrom?: string;
  enrollmentTo?: string;
  page?: number;
  limit?: number;
}

export interface CreateStudentInput {
  leadId: string;
  name: string;
  phone?: string;
  email?: string;
  course?: string | null;
  team?: string | null;
  assignedTo?: string | null;
  initialLeadResponse?: string | null;
  primaryConcern?: string | null;
  followupStrategyType?: string | null;
  demoScheduled?: boolean;
  demoAttended?: boolean;
  firstContactTime?: string | null;
  lastFollowupDate?: string | null;
  enrollmentDate?: string;
  status?: StudentStatus;
  feeStatus?: FeeStatus;
  totalFee?: number;
  paidAmount?: number;
  notes?: string;
  language?: string;
  paymentMethod?: string;
  paymentReceipt?: { name: string; url: string; key: string; size?: number; mimeType?: string } | null;
  /** Each payment taken now (and the money already on the lead, as one). They add up to paidAmount. */
  payments?: StudentPayment[];
  hasBonus?: boolean;
  bonusAmount?: number;
}

/**
 * What a course is taught in, and how the money came in.
 *
 * Fixed lists, not typed boxes. Finance already holds enrolments whose language
 * reads "MALAYALAM", "Malayalam" and "malayalam" — three answers to one
 * question, which nothing can count across. The payment methods are spelled the
 * way finance spells them, because the value is sent straight into its
 * `declaredPaymentMethod` and a mismatch is refused at the far end.
 */
export const ENROLMENT_LANGUAGES = ["English", "Malayalam", "Hindi/Urdu", "Tamil"] as const;
export type EnrolmentLanguage = (typeof ENROLMENT_LANGUAGES)[number];

export const ENROLMENT_PAYMENT_METHODS = [
  "cash", "bank_transfer", "cheque", "card",
  // The card machine at the desk (the owner, 2026-11-13) — beside Card, and treated as Card is.
  "pos",
  "easebuzz_emi", "tabby", "tabby_dgo", "tamara", "tamara_ksa", "miles_wallet", "billexpro", // tamara_ksa: Tamara's Saudi account (2026-11-17); tabby_dgo: Tabby's DGO account (2026-11-18)
  // Rupees into the INR account (the user, 2026-10-13) — finance's "INR Bank Account".
  "inr_bank_account",
  // Razorpay pays out in rupees (the owner, 2026-11-13) — treated as INR Transfer is.
  "razorpay",
] as const;
export type EnrolmentPaymentMethod = (typeof ENROLMENT_PAYMENT_METHODS)[number];

/**
 * The methods that are rupees by their nature: INR Transfer, and Razorpay (the
 * owner, 2026-11-13), which pays out in rupees. Picking one puts a payment back
 * in INR — one list, so the two can't drift apart.
 */
export const RUPEE_PAYMENT_METHODS: readonly string[] = ["inr_bank_account", "razorpay"];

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
  miles_wallet: "Miles Wallet", // 2026-12-08
  billexpro: "BillExPro",
  inr_bank_account: "INR Transfer",
  razorpay: "Razorpay",
};

/** A receipt, once it is in storage. */
export interface StoredReceipt {
  name: string;
  url: string;
  key: string;
  size?: number;
  mimeType?: string;
}

/**
 * Whether an email can be this client's (one email, one client — 2026-10-10):
 * finance files an enrolment under whoever has its email, so one another
 * client here already holds is refused, naming them — never their phone.
 */
export interface EmailCheck {
  ok: boolean;
  takenBy?: { kind: "student" | "lead"; name: string; code?: string };
  /** "This email is already used by mohammed lebbie (STU-0021), a different client — enter Halif's own email." */
  message?: string;
}

/**
 * One payment taken at the close — a client may pay part in cash and part by
 * card, each with its own receipt. They add up to the enrolment's paidAmount.
 */
export interface StudentPayment {
  method: string;
  /** In INR. */
  amount: number;
  receipt: StoredReceipt;
  paidAt: string;
  /** The money already on the lead before the close, as one payment. */
  collectedBefore?: boolean;
  /** Handed over in dirhams (2026-10-13): the AED and INR for 1 AED; `amount` is the INR it came to. */
  original?: PaymentOriginal;
}

/** A payment handed over in AED: how much, and INR for 1 AED. */
export interface PaymentOriginal {
  currency: "AED";
  amount: number;
  rate: number;
}

/**
 * The currency the fees and payments are in — Banglore's finance organisation
 * keeps its books in INR, and every amount goes to it as INR, unconverted.
 */
export const BASE_CURRENCY = "INR";
