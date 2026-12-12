/**
 * The activity log (ported from the Draw CRM, 2026-12-12) against a scratch database: the server writes a signed-in
 * person's saves, deletes and exports (never a read, never the page log itself, never someone impersonating them);
 * sign-ins and sign-outs become lines of the same log; the website's pages and listening are kept (bad ones dropped);
 * one person's day comes back in order with their lead changes and sign-ins, for the Super Admin only.
 * Run: scripts/activity-log-check.sh. Scratch database only.
 */
import { Types } from "mongoose";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\//.test(uri) || !/scratch/.test(uri)) { console.error(`Refusing: ${uri}`); process.exit(1); }
let failures = 0, checks = 0;
const check = (label: string, ok: boolean, detail = "") => { checks++; if (ok) console.log(`  ✓ ${label}`); else { failures++; console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`); } };
const j = (v: unknown) => String(JSON.stringify(v)).slice(0, 600);

const vapid = (await import("web-push")).default.generateVAPIDKeys();
Object.assign(process.env, {
  VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, JWT_SECRET: "activity-log-check-jwt", JWT_REFRESH_SECRET: "activity-log-check-refresh",
  NODE_ENV: "test", RUN_SCHEDULERS: "false", WHATSAPP: "off",
});
const mongoose = (await import("mongoose")).default;
await mongoose.connect(uri);
await mongoose.connection.dropDatabase();
const db = mongoose.connection.db!;
const { signAccessToken } = await import("../src/utils/jwt.js");
const express = (await import("express")).default;
const routes = (await import("../src/routes/index.js")).default;
const { errorHandler } = await import("../src/middleware/errorHandler.js");
const { activityLog, lineFor, targetOf } = await import("../src/middleware/activityLog.js");
const { ActivityEvent } = await import("../src/models/ActivityEvent.js");
const { User } = await import("../src/models/User.js");
const app = express();
app.set("trust proxy", false);
app.use(express.json());
app.use(activityLog);
app.use("/api/v1", routes);
app.use(errorHandler);
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const port = (server.address() as { port: number }).port;
const tokens: Record<string, string> = {};
const api = async (method: string, path: string, who: string | null, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, { method, headers: { "content-type": "application/json", "user-agent": "activity-log-check", ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
};
const settle = () => new Promise((r) => setTimeout(r, 300));

const role = { admin: new Types.ObjectId(), staff: new Types.ObjectId() };
await db.collection("roles").insertMany([
  { _id: role.admin, roleName: "Super Admin", isSystemRole: true, permissions: {} },
  { _id: role.staff, roleName: "Sales Staff", isSystemRole: false, permissions: { leads: { view: true, edit: true, create: true }, users: { view: true } } },
]);
const ids: Record<string, Types.ObjectId> = {};
const PASSWORD = "Check-only-pass-1";
for (const [n, r] of [["Admin", role.admin], ["Ann", role.staff]] as const) {
  // Through the model, so the password is hashed as a real account's is.
  const u = await User.create({ name: n, email: `${n.toLowerCase()}@test.local`, password: PASSWORD, role: r, status: "active" });
  ids[n] = u._id as Types.ObjectId;
  tokens[n] = signAccessToken({ userId: String(ids[n]), email: `${n.toLowerCase()}@test.local`, roleId: String(r) });
}
const lead = new Types.ObjectId();
const now = new Date();
await db.collection("leads").insertOne({ _id: lead, name: "Client A", phone: "+910000000001", assignedTo: ids.Ann, reporter: ids.Ann, status: "assigned", notes: [], activityLogs: [{ action: "status_changed", description: "Status changed from \"assigned\" to \"followup\"", performedBy: ids.Ann, createdAt: now }] });

console.log("\nThe rules");
check("a save is kept, with what it was done to", lineFor("PUT", `/api/v1/leads/${lead}`)?.kind === "action" && targetOf(`/api/v1/leads/${lead}/notes`)?.id === String(lead) && targetOf(`/api/v1/leads/${lead}/notes`)?.type === "lead");
check("a read isn't; the page log, sign-in, the currency sync and push aren't", lineFor("GET", "/api/v1/leads") === null && lineFor("POST", "/api/v1/activity/track") === null
  && lineFor("POST", "/api/v1/auth/login") === null && lineFor("PUT", "/api/v1/auth/preferences") === null && lineFor("POST", "/api/v1/push/subscribe") === null);
check("exports are: reports/export/excel, users/:id/export-pdf", lineFor("GET", "/api/v1/reports/export/excel")?.kind === "export" && lineFor("GET", `/api/v1/users/${lead}/export-pdf`)?.kind === "export");

console.log("\nThe server writes saves");
let r = await api("PUT", `/leads/${lead}`, "Ann", { notes: "x" });
await settle();
let ev = await ActivityEvent.find({ user: ids.Ann }).lean();
check("Ann's save of the lead: one line, its route and the lead, whatever came back", ev.length === 1 && ev[0]!.kind === "action" && ev[0]!.target?.id === String(lead) && ev[0]!.method === "PUT" && typeof ev[0]!.status === "number", j({ s: r.status, ev }));
check("…and never what she typed", !JSON.stringify(ev).includes("\"notes\":\"x\""));
await api("GET", "/leads", "Ann");
await settle();
check("…reading the leads adds nothing", (await ActivityEvent.countDocuments({ user: ids.Ann })) === 1);
await api("POST", "/activity/track", "Ann", { events: [] });
await settle();
check("…nor an empty page log", (await ActivityEvent.countDocuments({ user: ids.Ann })) === 1);
await api("PUT", `/leads/${lead}`, null, { notes: "x" });
await settle();
check("nobody signed in: nothing", (await ActivityEvent.countDocuments({})) === 1);

console.log("\nSign-ins and sign-outs");
r = await api("POST", "/auth/login", null, { email: "ann@test.local", password: PASSWORD });
await settle();
let sign = await ActivityEvent.find({ user: ids.Ann, kind: "sign" }).lean();
check("a sign-in: one 'Signed in' line, with the device", r.status === 200 && sign.length === 1 && sign[0]!.label === "Signed in" && /activity-log-check/.test(sign[0]!.detail ?? ""), j({ s: r.status, sign }));
r = await api("POST", "/auth/login", null, { email: "ann@test.local", password: "wrong-one" });
await settle();
check("a wrong password: refused, no line", r.status === 401 && (await ActivityEvent.countDocuments({ user: ids.Ann, kind: "sign" })) === 1);
r = await api("POST", "/auth/logout", "Ann");
await settle();
sign = await ActivityEvent.find({ user: ids.Ann, kind: "sign" }).sort({ createdAt: 1 }).lean();
check("a sign-out: 'Signed out'", r.status === 200 && sign.length === 2 && sign[1]!.label === "Signed out", j(sign));
r = await api("POST", "/auth/logout", null);
check("signing out not signed in: refused", r.status === 401);

console.log("\nImpersonation never counts as the person");
r = await api("POST", `/users/${ids.Ann}/impersonate`, "Admin");
tokens.AsAnn = r.body.data?.accessToken ?? "";
check("the Super Admin gets a token as Ann", r.status === 200 && !!tokens.AsAnn, j(r.body));
const before = await ActivityEvent.countDocuments({ user: ids.Ann });
await api("PUT", `/leads/${lead}`, "AsAnn", { notes: "y" });
r = await api("POST", "/activity/track", "AsAnn", { events: [{ kind: "page", path: "/leads", at: new Date().toISOString(), seconds: 9 }] });
await api("POST", "/auth/logout", "AsAnn");
await settle();
check("a save, a page and a sign-out as Ann: nothing on Ann's log", r.body.data?.kept === 0 && (await ActivityEvent.countDocuments({ user: ids.Ann })) === before, j(r.body));
r = await api("GET", "/leads", "AsAnn");
check("…and the token still works as Ann", r.status === 200, String(r.status));
check("Ann's own token: still not impersonated (her save above counted)", before >= 1);

console.log("\nThe website's pages and listening");
const t0 = new Date(Date.now() - 5 * 60_000).toISOString();
r = await api("POST", "/activity/track", "Ann", { events: [
  { kind: "page", path: "/leads?status=new", title: "Leads", at: t0, seconds: 75 },
  { kind: "listen", callId: String(new Types.ObjectId()), part: 1, at: t0, seconds: 42.4 },
  { kind: "page", path: "no-slash", at: t0, seconds: 3 },
  { kind: "listen", callId: "nope", at: t0, seconds: 3 },
  { kind: "page", path: "/old", at: new Date(Date.now() - 3 * 86_400_000).toISOString(), seconds: 3 },
  { kind: "page", path: "/later", at: new Date(Date.now() + 3_600_000).toISOString(), seconds: 3 },
  { kind: "weird", path: "/x", at: t0, seconds: 3 },
  null,
] });
check("two kept, six bad ones dropped", r.status === 200 && r.body.data?.kept === 2, j(r.body));
const page = await ActivityEvent.findOne({ user: ids.Ann, kind: "page" }).lean();
const listen = await ActivityEvent.findOne({ user: ids.Ann, kind: "listen" }).lean();
check("the page without its query, 75 seconds; the listening rounded, its part named", page?.path === "/leads" && page.seconds === 75 && listen?.seconds === 42 && /part 2/.test(listen.label), j({ page, listen }));
r = await api("POST", "/activity/track", "Ann", { events: "x" });
check("not a list: refused", r.status === 400);
r = await api("POST", "/activity/track", null, { events: [] });
check("not signed in: refused", r.status === 401);

console.log("\nThe Timeline");
const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(new Date());
r = await api("GET", `/activity/timeline?userId=${ids.Ann}&day=${day}`, "Admin");
const lines = (r.body.data?.lines ?? []) as Array<{ kind: string; label: string; at: string; target?: { name?: string } }>;
const kinds = lines.map((l) => l.kind);
check("the Super Admin: Ann's day with her page, listening, save, lead change and sign-in, in order", r.status === 200 && ["page", "listen", "action", "lead", "sign"].every((k) => kinds.includes(k))
  && lines.every((l, i, a) => i === 0 || a[i - 1]!.at <= l.at), j(r.body));
check("…sign-ins shown as lines: 'Signed in' and 'Signed out'", lines.some((l) => l.kind === "sign" && l.label === "Signed in") && lines.some((l) => l.kind === "sign" && l.label === "Signed out"));
check("…the lead named on its lines, and the totals", lines.some((l) => l.kind === "action" && l.target?.name === "Client A") && r.body.data.totals.pageSeconds === 75 && r.body.data.totals.listenSeconds === 42 && r.body.data.totals.sign === 2, j(r.body.data?.totals));
r = await api("GET", `/activity/timeline?userId=${ids.Ann}&day=${day}`, "Ann");
check("anyone else: refused", r.status === 403);
r = await api("GET", `/activity/timeline?userId=${ids.Ann}&day=${day}`, "AsAnn");
check("the Super Admin impersonating Ann (Ann's role): refused", r.status === 403);
r = await api("GET", `/activity/timeline?userId=${ids.Ann}&day=${day}`, null);
check("not signed in: refused", r.status === 401);
r = await api("GET", `/activity/timeline?userId=nope&day=${day}`, "Admin");
check("no person: refused", r.status === 400);
r = await api("GET", `/activity/timeline?userId=${ids.Ann}&day=2026-1-1`, "Admin");
check("a day not YYYY-MM-DD: refused", r.status === 400);
r = await api("GET", `/activity/timeline?userId=${ids.Ann}&day=2020-01-01`, "Admin");
check("a day with nothing: empty", r.status === 200 && r.body.data.lines.length === 0);

server.close();
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
console.log(`\n${checks - failures}/${checks} checks passed${failures ? ` — ${failures} FAILED` : ""}`);
process.exit(failures ? 1 : 0);
