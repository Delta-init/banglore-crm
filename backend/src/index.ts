import "dotenv/config";
import { createServer } from "http";
import path from "path";
import { mkdirSync } from "fs";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { connectDB } from "./config/database.js";
import { env } from "./config/env.js";
import routes from "./routes/index.js";
import { errorHandler, notFound } from "./middleware/errorHandler.js";
import { initSocket } from "./socket.js";
import { startReminderScheduler } from "./services/reminderScheduler.js";
import { startSplitScheduler } from "./services/splitScheduler.js";
import { startBackupScheduler } from "./services/backupService.js";
import { startFinanceHandoverWorker } from "./services/financeHandoverWorker.js";
import { startLeadPaymentDecisionScheduler } from "./services/leadPaymentDecisions.js";
import { startWhatsApp } from "./services/whatsapp/service.js";
import { activityLog } from "./middleware/activityLog.js";

// ─── Ensure upload directories exist ─────────────────────────────────────────
mkdirSync(path.join(process.cwd(), "uploads", "recordings"), { recursive: true });

const app = express();

// ─── Security & Parsing Middleware ────────────────────────────────────────────
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" }, // allow audio files to be fetched cross-origin
}));
app.use(
  cors({
    origin: [env.CLIENT_URL, "http://localhost:3001", "http://localhost:19006"],
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

if (env.NODE_ENV === "development") {
  app.use(morgan("dev"));
}

// ─── Static: serve call recordings ───────────────────────────────────────────
// Recordings uploaded by the Android app are served at /recordings/<filename>
app.use("/recordings", express.static(path.join(process.cwd(), "uploads", "recordings")));

// ─── API Routes ───────────────────────────────────────────────────────────────
// Every save, delete, upload and export by a signed-in person, written once it is answered (2026-12-12).
app.use(activityLog);
app.use("/api/v1", routes);

// ─── 404 & Error Handlers ─────────────────────────────────────────────────────
app.use(notFound);
app.use(errorHandler);

// ─── Start Server ─────────────────────────────────────────────────────────────
const start = async () => {
  await connectDB();
  const httpServer = createServer(app);
  initSocket(httpServer);
  httpServer.listen(env.PORT, () => {
    console.log(`🚀 Server running on http://localhost:${env.PORT} [${env.NODE_ENV}]`);
    console.log(`📋 API Base: http://localhost:${env.PORT}/api/v1`);
    // Start after server is listening so Socket.IO is ready for emitToUser.
    // Off in a second process against the same database: these assign leads and
    // notify people on a timer, and two of them do it twice.
    if (env.RUN_SCHEDULERS) {
      // Each person's linked WhatsApp, back after a restart (WHATSAPP=off keeps a server out of it). One process only.
      startWhatsApp();
      startReminderScheduler();
      startSplitScheduler();
      startBackupScheduler();
      // Finance's decision on each balance payment sent from a lead — only an approved one counts (2026-11-25).
      startLeadPaymentDecisionScheduler();
    } else {
      console.log("⏸️  RUN_SCHEDULERS=false — the timed jobs are not running in this process");
    }
    // Outside the gate: idempotent on the CRM's own id.
    startFinanceHandoverWorker();
  });
};

start();

export default app;
