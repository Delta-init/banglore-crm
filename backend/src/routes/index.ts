import { Router } from "express";
import mentorRoutes from "./mentorRoutes.js";
import authRoutes from "./authRoutes.js";
import myTrackerRoutes from "./myTrackerRoutes.js";
import userRoutes from "./userRoutes.js";
import roleRoutes from "./roleRoutes.js";
import leadRoutes from "./leadRoutes.js";
import userLeadRoutes from "./userLeadRoutes.js";
import leadTransferRoutes from "./leadTransferRoutes.js";
import teamRoutes from "./teamRoutes.js";
import courseRoutes from "./courseRoutes.js";
import sheetsRoutes from "./sheetsRoutes.js";
import reportRoutes from "./reportRoutes.js";
import pushRoutes from "./pushRoutes.js";
import aiRoutes from "./aiRoutes.js";
import studentRoutes from "./studentRoutes.js";
import balancePaymentRoutes from "./balancePaymentRoutes.js";
import callRoutes from "./callRoutes.js";
import appRoutes from "./appRoutes.js";
import publicRoutes from "./publicRoutes.js";
import portalRoutes from "./portalRoutes.js";
import whatsappRoutes from "./whatsappRoutes.js";
import walletRoutes from "./walletRoutes.js";
import rewardsRoutes from "./rewardsRoutes.js";
import activityRoutes from "./activityRoutes.js";

const router = Router();

router.use("/auth", authRoutes);
// Server-to-server, from the Root portal. Guarded by a shared secret, not a
// session — see portalRoutes.
router.use("/service", portalRoutes);
router.use("/my-tracker", myTrackerRoutes);
router.use("/users", userRoutes);
router.use("/users", userLeadRoutes);
// A person's open leads to someone else, or split (2026-11-10).
router.use("/lead-transfers", leadTransferRoutes);
router.use("/roles", roleRoutes);
router.use("/leads", leadRoutes);
router.use("/teams", teamRoutes);
router.use("/courses", courseRoutes);
router.use("/sheets",  sheetsRoutes);
router.use("/reports", reportRoutes);
router.use("/push",    pushRoutes);
router.use("/ai",       aiRoutes);
router.use("/students", studentRoutes);
// Part-paid closes and their next payments, for finance to approve (2026-10-13).
router.use("/balance-payments", balancePaymentRoutes);
// The mentor calendar this CRM reads from the Delta LMS (2026-10-17, as in Draw) — see mentorRoutes.
router.use("/mentors", mentorRoutes);
router.use("/calls",    callRoutes);
// WhatsApp (2026-10-27): each person's own linked WhatsApp, its chats and the lead page's card. Its media links are signed, not authenticated.
router.use("/whatsapp", whatsappRoutes);
router.use("/wallet",   walletRoutes);    // My Wallet, from the HRMS (2026-11-04)
router.use("/rewards",  rewardsRoutes);   // Gift rewards: target, shelf, the gift chosen (2026-11-04)
// The activity log: pages and listening from the website, and the Super Admin's Timeline (2026-12-12).
router.use("/activity", activityRoutes);
router.use("/app",      appRoutes);       // CallRecorder auto-update
router.use("/public",   publicRoutes);    // Public routes — no auth required

// Health check
router.get("/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

export default router;
