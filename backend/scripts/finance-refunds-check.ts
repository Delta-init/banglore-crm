/**
 * Refunds from finance (services/financeRefunds.ts, 2026-12-25), on a scratch database, against a stand-in finance
 * (GET /api/v1/integrations/enrolments/cancellations, signed, with the organization header):
 *   1. A close finance cancelled: marked not counted in sales by "Finance" — reason "Refunded in finance · IN-… — why",
 *      source "finance", the invoice number kept — and out of the figures; a second pass changes nothing; a person
 *      here can't count it again.
 *   2. A person's mark: never touched — finance cancelling that close too keeps it as it is, and finance dropping it
 *      never clears it.
 *   3. Another CRM's invoice (crm "draw"), or an id that isn't a Student here: ignored; an older one finance tags "delta"
 *      (untagged) whose id is a Student here: taken, and cleared when dropped.
 *   4. Finance down (503), a bad signature (401), or an answer without a list: nothing changes, nothing cleared.
 *   5. Finance undoes the cancellation: the mark comes off, the figures are back.
 *   6. FINANCE_REFUND_SYNC off: nothing.
 *
 * Run by finance-refunds-check.sh. Scratch database only.
 */
import crypto from "node:crypto";
import http from "node:http";
import { Types } from "mongoose";
import type { IRole } from "../src/types/index.js";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/crm-finance-refunds-scratch$/.test(uri)) {
  console.error(`Refusing to run: MONGODB_URI must be the scratch database, got "${uri}"`);
  process.exit(1);
}
let failures = 0, checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (ok) console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  else { failures++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
const section = (s: string) => console.log(`\n${s}`);
const j = (v: unknown) => String(JSON.stringify(v)).slice(0, 400);
const statusOf = (e: unknown) => (e as { status?: number }).status;

/* ── A stand-in finance: the invoices cancelled in organization org-blr ─────────────────────────── */

const SECRET = "finance-refunds-check-secret-0123456789";
const ORG = "org-blr";
type Item = { invoiceId: string; invoiceNumber: string; externalId: string; crm: string | null; cancelledOn: string; reason: string; byName: string; closed: boolean; refundableMinor: number; refundedMinor: number; currency: string };
const fin = { items: [] as Item[], mode: "ok" as "ok" | "down" | "nolist", asked: 0, orgs: [] as string[] };
const server = http.createServer((req, res) => {
  const send = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  const url = req.url ?? "/";
  const ts = String(req.headers["x-delta-timestamp"] ?? ""), nonce = String(req.headers["x-delta-nonce"] ?? "");
  const canonical = [String(req.method), url, ts, nonce, crypto.createHash("sha256").update("").digest("hex")].join("\n");
  if (req.headers["x-delta-signature"] !== crypto.createHmac("sha256", SECRET).update(canonical).digest("hex")) return send(401, { error: { message: "Bad signature" } });
  fin.asked++;
  fin.orgs.push(String(req.headers["x-delta-org"] ?? ""));
  if (req.method !== "GET" || url !== "/api/v1/integrations/enrolments/cancellations") return send(404, { error: { message: "Not found" } });
  if (fin.mode === "down") return send(503, { error: { message: "down" } });
  if (fin.mode === "nolist") return send(200, { data: {} });
  send(200, { data: { items: fin.items } });
});
await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));

const vapid = (await import("web-push")).default.generateVAPIDKeys();
Object.assign(process.env, {
  VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey,
  JWT_SECRET: "finance-refunds-check-jwt-0123456789", JWT_REFRESH_SECRET: "finance-refunds-check-refresh-0123456789",
  NODE_ENV: "test", RUN_SCHEDULERS: "false", ROOT_ERP_SECRET: "",
  HRMS_API_URL: "", HRMS_CLIENT_ID: "", HRMS_INTEGRATION_SECRET: "",
  FINANCE_API_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}`, FINANCE_CLIENT_ID: "banglore-crm-check",
  FINANCE_INTEGRATION_SECRET: SECRET, FINANCE_ORG_ID: ORG, FINANCE_REFUND_SYNC: "true",
  R2_ACCOUNT_ID: "", R2_ACCESS_KEY_ID: "", R2_SECRET_ACCESS_KEY: "",
});

const mongoose = (await import("mongoose")).default;
await mongoose.connect(uri);
await mongoose.connection.dropDatabase();
const db = mongoose.connection.db!;

const now = Date.now();
const ago = (min: number) => new Date(now - min * 60_000);
const staffRole = new Types.ObjectId(), superRole = new Types.ObjectId();
await db.collection("roles").insertMany([
  { _id: staffRole, roleName: "Sales Staff", isSystemRole: false, permissions: {} },
  { _id: superRole, roleName: "Super Admin", isSystemRole: true, permissions: {} },
]);
const seller = { _id: new Types.ObjectId(), name: "Sam Seller", email: "sam@t.local", password: "x", role: staffRole, status: "active" };
const sup = { _id: new Types.ObjectId(), name: "Sue Super", email: "sue@t.local", password: "x", role: superRole, status: "active" };
await db.collection("users").insertMany([seller, sup]);

const close = (name: string, amount: number) => {
  const leadId = new Types.ObjectId(), studentId = new Types.ObjectId();
  return {
    lead: {
      _id: leadId, name, phone: `+9198${Math.floor(Math.random() * 1e8)}`, status: "closed", assignedTo: seller._id, reporter: seller._id,
      sellingAmount: amount, closedAt: ago(40), notes: [], activityLogs: [], reminders: [], createdAt: ago(600), updatedAt: ago(30),
      payments: [{ _id: new Types.ObjectId(), amount, paidAt: ago(30), addedBy: seller._id }],
    },
    student: {
      _id: studentId, leadId, name: `S ${name}`, email: `${String(studentId)}@s.local`, assignedTo: seller._id, totalFee: amount, paidAmount: amount,
      pendingAmount: 0, status: "active", enrollmentNumber: `EN-${String(studentId).slice(-6)}`, enrollmentDate: ago(25), createdAt: ago(25), updatedAt: ago(25),
    },
  };
};
const a = close("Refunded close", 10000), b = close("Person-marked close", 4000), c = close("Other close", 2500);
await db.collection("leads").insertMany([a.lead, b.lead, c.lead]);
await db.collection("students").insertMany([a.student, b.student, c.student]);
const item = (externalId: Types.ObjectId, invoiceNumber: string, crm: string | null, reason = ""): Item => ({
  invoiceId: `inv-${invoiceNumber}`, invoiceNumber, externalId: String(externalId), crm, cancelledOn: "2026-12-24", reason,
  byName: "Accounts", closed: false, refundableMinor: 0, refundedMinor: 0, currency: "INR",
});

await import("../src/models/User.js");
const { env } = await import("../src/config/env.js");
const { syncFinanceRefunds } = await import("../src/services/financeRefunds.js");
const svc = await import("../src/services/notCountedService.js");
const { ReportService } = await import("../src/services/reportService.js");
const role = (superAdmin: boolean) => ({ roleName: superAdmin ? "Super Admin" : "Sales Staff", isSystemRole: superAdmin }) as unknown as IRole;
const asSup = { userId: String(sup._id), role: role(true) };

type Mark = { at?: Date; byName?: string; reason?: string; source?: string; invoiceNumber?: string };
type LeadDoc = { notCountedInSales?: Mark; payments: { notCounted?: boolean }[]; status: string; activityLogs: { action: string; description: string }[] };
const leadOf = async (x: { lead: { _id: Types.ObjectId } }) => (await db.collection("leads").findOne({ _id: x.lead._id })) as LeadDoc | null;
const markOf = async (x: { lead: { _id: Types.ObjectId } }) => (await leadOf(x))?.notCountedInSales ?? null;
const studentMarkOf = async (x: { student: { _id: Types.ObjectId } }) =>
  ((await db.collection("students").findOne({ _id: x.student._id })) as { notCountedInSales?: Mark } | null)?.notCountedInSales ?? null;
const revenue = async () => (await new ReportService().getRevenueOverview()).totalRevenue;

section("Before");
check("₹16,500 of sales", (await revenue()) === 16500, String(await revenue()));
const none = await syncFinanceRefunds();
check("nothing cancelled in finance: nothing changes", none.marked === 0 && none.cleared === 0 && !none.failed.length && fin.orgs.at(-1) === ORG, j(none));

section("1. A close finance cancelled");
fin.items = [item(a.student._id, "IN-0101", "banglore", "Client asked for a refund")];
const r1 = await syncFinanceRefunds();
const mA = await markOf(a);
check("marked once", r1.marked === 1 && r1.cleared === 0, j(r1));
check("by Finance, its reason and invoice kept, source finance",
  mA?.byName === "Finance" && mA.reason === "Refunded in finance · IN-0101 — Client asked for a refund" && mA.source === "finance" && mA.invoiceNumber === "IN-0101", j(mA));
const leadA = await leadOf(a);
check("the lead stays closed, its payment marked, its history says so (under its reporter)",
  leadA?.status === "closed" && leadA.payments.every((p) => p.notCounted === true) && leadA.activityLogs.some((l) => l.action === "sale_not_counted" && /IN-0101/.test(l.description)), j(leadA?.activityLogs));
check("the enrolment marked", (await studentMarkOf(a))?.source === "finance");
check("out of the figures: ₹6,500", (await revenue()) === 6500, String(await revenue()));
const r1b = await syncFinanceRefunds();
check("a second pass: nothing", r1b.marked === 0 && r1b.cleared === 0, j(r1b));
let err = ""; try { await svc.markCounted(String(a.lead._id), asSup); } catch (e) { err = `${statusOf(e)}`; }
check("a Super Admin can't count it again here", err === "409" && (await markOf(a))?.source === "finance", err);
const stA = await svc.notCountedStatus(String(a.lead._id), asSup);
check("the lead page says finance, with the invoice", stA.notCountedInSales?.source === "finance" && stA.notCountedInSales.invoiceNumber === "IN-0101", j(stA));

section("2. A person's mark");
await svc.markNotCounted(String(b.lead._id), asSup, "Closed by the team leader");
fin.items = [...fin.items, item(b.student._id, "IN-0102", null, "Duplicate")];
const r2 = await syncFinanceRefunds();
const mB = await markOf(b);
check("finance cancelling it too: the person's mark kept as it was", r2.marked === 0 && mB?.source === "person" && mB.byName === "Sue Super" && mB.reason === "Closed by the team leader", j({ r2, mB }));
fin.items = fin.items.filter((i) => i.invoiceNumber !== "IN-0102");
const r2b = await syncFinanceRefunds();
check("finance dropping it: the person's mark not cleared", r2b.cleared === 0 && (await markOf(b))?.source === "person", j(r2b));

section("3. Not this CRM's");
fin.items = [...fin.items, item(c.student._id, "DR-0007", "draw"), item(new Types.ObjectId(), "IN-0999", "banglore"), { ...item(c.student._id, "IN-X", "banglore"), externalId: "not-an-id" }];
const r3 = await syncFinanceRefunds();
check("another CRM's invoice, an unknown id, a malformed one: ignored", r3.marked === 0 && !(await markOf(c)), j(r3));
fin.items = fin.items.filter((i) => i.invoiceNumber === "IN-0101");
fin.items = [...fin.items, item(c.student._id, "IN-0050", "delta", "Older invoice")];
const r3b = await syncFinanceRefunds();
check("an older close finance tags \"delta\" (untagged), its id a Student here: taken", r3b.marked === 1 && (await markOf(c))?.invoiceNumber === "IN-0050", j(r3b));
fin.items = fin.items.filter((i) => i.invoiceNumber !== "IN-0050");
const r3c = await syncFinanceRefunds();
check("…and cleared when finance drops it", r3c.cleared === 1 && !(await markOf(c)), j(r3c));

section("4. Finance can't be asked");
fin.mode = "down";
const saved = [...fin.items];
fin.items = [];
const r4 = await syncFinanceRefunds();
check("down (503): failed, nothing cleared", r4.failed.includes(ORG) && r4.cleared === 0 && (await markOf(a))?.source === "finance", j(r4));
fin.mode = "nolist";
const r4b = await syncFinanceRefunds();
check("an answer without a list: failed, nothing cleared", r4b.failed.includes(ORG) && r4b.cleared === 0 && (await markOf(a))?.source === "finance", j(r4b));
fin.mode = "ok";
const realSecret = env.FINANCE_INTEGRATION_SECRET;
env.FINANCE_INTEGRATION_SECRET = "the-wrong-secret-0123456789";
const r4c = await syncFinanceRefunds();
env.FINANCE_INTEGRATION_SECRET = realSecret;
check("a bad signature (401): failed, nothing cleared", r4c.failed.includes(ORG) && r4c.cleared === 0 && (await markOf(a))?.source === "finance", j(r4c));
fin.items = saved;

section("5. Finance undoes the cancellation");
fin.items = [];
const r5 = await syncFinanceRefunds();
check("cleared once", r5.cleared === 1 && r5.marked === 0, j(r5));
const leadBack = await leadOf(a);
check("the lead, its payments and its enrolment unmarked; history says so",
  !leadBack?.notCountedInSales && leadBack!.payments.every((p) => p.notCounted === undefined) && !(await studentMarkOf(a))
  && leadBack!.activityLogs.some((l) => l.action === "sale_counted" && /IN-0101/.test(l.description)), j(leadBack?.activityLogs));
check("back in the figures: ₹12,500 (the person-marked close still out)", (await revenue()) === 12500, String(await revenue()));
check("the person's mark still there", (await markOf(b))?.source === "person");
const r5b = await syncFinanceRefunds();
check("a second pass: nothing", r5b.marked === 0 && r5b.cleared === 0, j(r5b));

section("6. Switched off");
fin.items = [item(a.student._id, "IN-0101", "banglore")];
env.FINANCE_REFUND_SYNC = false;
const asked = fin.asked;
const r6 = await syncFinanceRefunds();
check("FINANCE_REFUND_SYNC=false: finance not asked, nothing marked", r6.off === true && fin.asked === asked && !(await markOf(a)), j(r6));
env.FINANCE_REFUND_SYNC = true;
const r6b = await syncFinanceRefunds();
check("…switched on again: marked", r6b.marked === 1 && (await markOf(a))?.source === "finance", j(r6b));

await mongoose.disconnect();
server.close();
console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
