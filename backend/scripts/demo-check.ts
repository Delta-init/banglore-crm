/**
 * The demo inside this server, end to end (src/demo). Run by demo-check.sh; scratch database only.
 *
 *   1 only a pass from Root's demo opens it, once, and it never opens the live server;
 *   2 every page's data loads as the demo's Super Admin, and none of it is the live database's;
 *   3 changes are kept in the demo and never reach the live database;
 *   4 the demo cannot connect to anything, is given no live setting, and goes when the live server goes.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { demoEnv, launchKey } from "../src/demo/inside.js";
import { DEMO_ADMIN } from "../src/demo/people.js";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/crm-scratch$/.test(uri)) { console.error("Refusing to run: not a scratch database"); process.exit(1); }
let failures = 0, checks = 0;
const check = (label: string, ok: unknown, detail = "") => { checks++; if (ok) console.log(`  ✓ ${label}`); else { failures++; console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`); } };
const section = (s: string) => console.log(`\n${s}`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const MARK = "LIVE-ONLY-MARK";
// A trap on this machine: anything the demo manages to call is counted here.
let trapped = 0;
const trap = createServer((_q, s) => { trapped++; s.end("{}"); }); await new Promise<void>((r) => trap.listen(0, "127.0.0.1", r));
const trapUrl = `http://127.0.0.1:${(trap.address() as { port: number }).port}`;
const PORT = Number(process.env.DEMO_CHECK_PORT ?? 5401), BASE = `http://127.0.0.1:${PORT}/api/v1`, DEMO = `${BASE}/in-demo`;
const live: Record<string, string> = {
  PATH: process.env.PATH!, HOME: process.env.HOME!, TMPDIR: process.env.TMPDIR ?? "/tmp", NODE_ENV: "production", PORT: String(PORT), MONGODB_URI: uri, RUN_SCHEDULERS: "false", WHATSAPP: "off", CLIENT_URL: "http://localhost:3990",
  JWT_SECRET: `${MARK}-jwt`, JWT_REFRESH_SECRET: `${MARK}-refresh`, ROOT_ERP_SECRET: `${MARK}-root`, ROOT_ORG_SECRET: `${MARK}-org`, ROOT_ERP_API_URL: trapUrl, FINANCE_API_URL: trapUrl, FINANCE_CLIENT_ID: MARK, FINANCE_INTEGRATION_SECRET: MARK, FINANCE_ORG_ID: MARK, HRMS_API_URL: trapUrl, HRMS_CLIENT_ID: MARK, HRMS_INTEGRATION_SECRET: MARK, CRM_API_URL: trapUrl, CALL_RECORDER_API_KEY: MARK,
  R2_ACCOUNT_ID: MARK, R2_ACCESS_KEY_ID: MARK, R2_SECRET_ACCESS_KEY: MARK, R2_BUCKET_NAME: MARK, R2_PUBLIC_URL: trapUrl, SUPER_ADMIN_EMAIL: "live@real.example",
  LMS_API_URL: trapUrl, LMS_SERVICE_SECRET: MARK, GEMINI_API_KEY: MARK, TELEGRAM_BOT_TOKEN: MARK, TELEGRAM_CHAT_ID: MARK, SHEETS_API_KEY: MARK, THREECX_URL: trapUrl, THREECX_API_KEY: MARK,
  ...(() => { const v = (require("web-push") as { generateVAPIDKeys: () => { publicKey: string; privateKey: string } }).generateVAPIDKeys(); return { VAPID_PUBLIC_KEY: v.publicKey, VAPID_PRIVATE_KEY: v.privateKey }; })(),
};

// ── The live database, with somebody and something of its own ──
await mongoose.connect(uri); const db = mongoose.connection.db!;
const role = await db.collection("roles").insertOne({ roleName: "Super Admin", isSystemRole: true, permissions: {} });
const liveUser = await db.collection("users").insertOne({ name: MARK, email: "live@real.example", password: "x", role: role.insertedId, status: "active" });
await db.collection("leads").insertOne({ name: MARK, phone: "+910000000001", status: "new", reporter: liveUser.insertedId, createdAt: new Date() });
const counts = async () => { const out: Record<string, number> = {}; for (const c of await db.listCollections().toArray()) { const n = await db.collection(c.name).countDocuments(); if (n) out[c.name] = n; } return JSON.stringify(Object.entries(out).sort()); };

const folders = () => readdirSync(tmpdir()).filter((f) => /^demo-(db|crm)-/.test(f));
const before = new Set(folders());
let server: ChildProcess;
process.once("exit", () => server?.kill("SIGKILL"));
const boot = async (extra: Record<string, string> = {}) => {
  server = spawn(process.execPath, ["--no-env-file", "src/index.ts"], { env: { ...live, ...extra }, stdio: ["ignore", "ignore", process.env.SHOW ? "inherit" : "ignore"] });
  for (let i = 0; i < 100; i++) { if (await fetch(`${BASE}/health`).then((r) => r.ok, () => false)) return; await wait(100); }
  throw new Error("the server did not start");
};
const kids = () => spawnSync("pgrep", ["-P", String(server.pid)]).stdout.toString().trim().split("\n").filter(Boolean);
const pass = (over: object = {}, key = launchKey(live)) => jwt.sign({ aud: "portal-demo", jti: randomUUID(), ...over }, key, { expiresIn: "5m" });
const ask = async (url: string, o: { method?: string; token?: string; body?: unknown } = {}) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(30_000), method: o.method ?? "GET", headers: { "content-type": "application/json", ...(o.token ? { authorization: `Bearer ${o.token}` } : {}) }, ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}) });
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* a file */ }
  return { status: r.status, text, json };
};

try {
  section("1 Who gets in");
  await boot();
  const start = await counts();
  check("nothing runs until somebody asks", kids().length === 0);
  check("no pass: refused", (await ask(`${DEMO}/leads`)).status === 401);
  check("a pass signed with another key: refused", (await ask(`${DEMO}/auth/sso-login`, { method: "POST", token: pass({}, "other"), body: { ssoToken: pass({}, "other") } })).status === 401);
  const liveToken = jwt.sign({ userId: String(liveUser.insertedId), email: "live@real.example", roleId: String(role.insertedId) }, live.JWT_SECRET!);
  check("a live sign-in does not start it", (await ask(`${DEMO}/leads`, { token: liveToken })).status === 401);
  check("still nothing running", kids().length === 0);
  const p = pass(), t0 = Date.now(), open = () => ask(`${DEMO}/auth/sso-login`, { method: "POST", token: p, body: { ssoToken: p } });
  let first = await open();
  // Still starting on a busy machine: asked again, as the website does.
  for (let i = 0; i < 5 && first.status === 503; i++) { await wait(3000); first = await open(); }
  const token = first.json?.data?.accessToken as string;
  check(`a pass opens it (${((Date.now() - t0) / 1000).toFixed(1)} s from cold)`, first.status === 200 && token, `${first.status} ${first.text.slice(0, 200)}`);
  check("as the demo's Super Admin", first.json?.data?.user?._id === DEMO_ADMIN.id && first.json?.data?.user?.role?.roleName === "Super Admin");
  check("the sign-in says it is a demo's", (jwt.decode(token) as { demo?: boolean })?.demo === true);
  check("the same pass a second time: refused", (await ask(`${DEMO}/auth/sso-login`, { method: "POST", token: p, body: { ssoToken: p } })).status === 401);
  check("the live server refuses a demo sign-in", (await ask(`${BASE}/leads`, { token })).status === 401);
  const n = trapped, onLive = await ask(`${BASE}/auth/sso-login`, { method: "POST", body: { ssoToken: pass() } });
  check("the live server refuses a demo pass", onLive.status !== 200 && !onLive.json?.data?.accessToken, String(onLive.status)); trapped = n;
  check("the demo refuses a live sign-in", (await ask(`${DEMO}/leads`, { token: liveToken })).status === 401);
  check("a refresh gives another demo sign-in", (jwt.decode((await ask(`${DEMO}/auth/refresh-token`, { method: "POST", body: { refreshToken: first.json.data.refreshToken } })).json?.data?.accessToken) as { demo?: boolean })?.demo === true);
  for (const x of ["%73ervice/roles", "service/roles", "sheets/sync", "app/version", "calls/contact-lookup?phone=1", "calls/webhook", "calls/3cx-template", "calls/upload-recording"]) check(`/${x} is not there`, (await ask(`${DEMO}/${x}`, { token })).status === 404);

  section("2 What it shows");
  const month = new Date().toISOString().slice(0, 7), day = new Date().toISOString().slice(0, 10);
  const lead = (await ask(`${DEMO}/leads?limit=5&status=followup`, { token })).json?.data?.[0]?._id, team = (await ask(`${DEMO}/teams`, { token })).json?.data?.[0]?._id, user = (await ask(`${DEMO}/users?limit=5`, { token })).json?.data?.find((u: any) => u._id !== DEMO_ADMIN.id)?._id, student = (await ask(`${DEMO}/students?limit=2`, { token })).json?.data?.[0]?._id, call = (await ask(`${DEMO}/calls/recent?limit=1`, { token })).json?.data?.calls?.[0]?._id, course = (await ask(`${DEMO}/courses`, { token })).json?.data?.[0]?._id;
  check("there are leads, teams, people, students, calls and courses", lead && team && user && student && call && course, JSON.stringify({ lead, team, user, student, call, course }));
  // Each main page's own address, and how many it shows.
  const rows = (x: any): number => (Array.isArray(x) ? x.length : typeof x === "number" ? x : 0);
  const pages: [string, string, (d: any) => unknown][] = [
    ["my enrolments", "students/enrolments/mine", (d) => rows(d) >= 3 && d.some((e: any) => e.steps?.some((s: any) => s.state === "done"))], ["balance payments", "balance-payments", (d) => rows(d.rows) >= 10 && d.reachable && d.counts.overdue > 0], ["balance payments paid", "balance-payments?state=all", (d) => rows(d.rows) >= 10],
    ["my reminders", "leads/reminders/mine", (d) => rows(d) >= 3], ["calls", "calls/recent?limit=100", (d) => rows(d.calls) === 100], ["call quality", "calls/qc-queue", (d) => rows(d.calls) >= 20], ["reviewed calls", "calls/qc-queue?status=reviewed", (d) => rows(d.calls) >= 5],
    ["own WhatsApp chats", "whatsapp/chats", (d) => rows(d.chats) >= 3], ["old books", "reports/old-books", (d) => rows(d.rows) >= 10], ["lead transfers", "lead-transfers", (d) => rows(d) >= 1], ["next split", `teams/${team}/upcoming-batch`, (d) => JSON.stringify(d).includes("leadsToReceive")],
    ["leaderboard", `reports/leaderboard?month=${new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 7)}`, (d) => JSON.stringify(d).match(/"closings":[1-9]/)], ["time spent", `activity/time-spent?from=${new Date().toISOString().slice(0, 7)}-01&to=${new Date().toISOString().slice(0, 10)}`, (d) => d.totalMinutes > 0],
  ];
  for (const [name, path, full] of pages) { const a = await ask(`${DEMO}/${path}`, { token }); let ok: unknown = false; try { ok = a.status === 200 && full(a.json.data); } catch { /* not the shape */ } check(`${name}: there is something to see`, ok, `${a.status} ${a.text.slice(0, 300)}`); }
  // Only for its list of addresses: the routes read their settings as they load.
  Object.assign(process.env, { JWT_SECRET: "x", JWT_REFRESH_SECRET: "x", VAPID_PUBLIC_KEY: live.VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY: live.VAPID_PRIVATE_KEY });
  const router = (await import("../src/routes/index.js")).default as unknown as { stack: any[] };
  const paths: string[] = [];
  const walk = (stack: any[], base: string) => { for (const l of stack) {
    if (l.route) { if (l.route.methods.get) for (const x of [l.route.path].flat()) paths.push(base + (x === "/" ? "" : x)); }
    else if (l.handle?.stack) walk(l.handle.stack, base + (l.regexp.source === "^\\/?(?=\\/|$)" ? "" : l.regexp.source.replace("^\\/", "/").replace("\\/?(?=\\/|$)", "").replace(/\\\//g, "/")));
  } };
  walk(router.stack, "");
  const member = (await ask(`${DEMO}/teams/${team}`, { token })).json?.data?.members?.[0]?._id;
  const ids: Record<string, string> = { leads: lead, teams: team, users: user, students: student, calls: call, courses: course, roles: DEMO_ADMIN.roleId };
  const bad: string[] = []; let loaded = 0, leaked = "";
  const todo = paths.filter((x) => !/^\/(service|sheets|app|calls\/(contact-|webhook|3cx-template))/.test(x));
  const one = async (raw: string) => {
    const path = raw.replace(/:(\w+)\??/g, (_m, name: string) => (/month/i.test(name) ? month : /team/i.test(name) ? team : name === "memberId" ? member : /user/i.test(name) ? user : name === "contextType" ? "lead" : name === "source" ? "REFERRAL" : /lead/i.test(name) ? lead : ids[raw.split("/")[1]!] ?? lead));
    const r = await ask(`${DEMO}${path}?month=${month}&date=${day}&from=${day}&to=${day}&q=ma&userId=${user}&day=${day}&email=someone@mail.crm-demo.example&chat=91555501`, { token }).catch((e: Error) => ({ status: 599, text: "", json: { message: e.message } }));
    if (r.text.includes(MARK)) leaked = path;
    if (r.status < 300) loaded++; else bad.push(`${r.status} ${path} ${r.json?.message ?? ""}`);
  };
  await Promise.all(Array.from({ length: 6 }, async () => { for (let x = todo.pop(); x; x = todo.pop()) await one(x); }));
  check(`${loaded} of ${paths.length} addresses answer with data`, loaded > paths.length / 2);
  check("none of it is from the live database", !leaked, leaked);
  console.log(bad.map((b) => `      ${b}`).join("\n"));
  check("nothing breaks or hangs", !bad.some((b) => /^(500|599)/.test(b)));
  const quick = { signal: AbortSignal.timeout(15_000) }, line = `${DEMO}/socket.io/?EIO=4&transport=polling`, hello = await (await fetch(line, quick)).text(), sid = /"sid":"([^"]+)"/.exec(hello)?.[1];
  await fetch(`${line}&sid=${sid}`, { ...quick, method: "POST", headers: { "content-type": "text/plain" }, body: `40${JSON.stringify({ token })}` });
  check("the live line connects to the demo", /^40\{"sid"/.test(await (await fetch(`${line}&sid=${sid}`, quick)).text()));

  section("3 What it changes");
  const made = await ask(`${DEMO}/leads`, { method: "POST", token, body: { name: "Added In Demo", phone: "+9155550199999", source: "WEBSITE" } });
  check("a lead can be added", made.status === 201, `${made.status} ${made.text.slice(0, 200)}`);
  check("and is there afterwards", (await ask(`${DEMO}/leads?search=Added%20In%20Demo`, { token })).text.includes("Added In Demo"));
  check("the demo's own account cannot be changed", (await ask(`${DEMO}/users/${DEMO_ADMIN.id}`, { method: "PUT", token, body: { status: "inactive" } })).status === 403 && (await ask(`${DEMO}/auth/change-password`, { method: "PUT", token, body: {} })).status === 403 && (await ask(`${DEMO}/roles/${DEMO_ADMIN.roleId}`, { method: "DELETE", token })).status === 403);
  check("nor with its id written another way", (await ask(`${DEMO}/users/%36${DEMO_ADMIN.id.slice(1)}`, { method: "PUT", token, body: { status: "inactive" } })).status === 403);
  check("no message can be sent", (await ask(`${DEMO}/whatsapp/connect`, { method: "POST", token })).status === 503);
  const viewAs = await ask(`${DEMO}/users/${user}/impersonate`, { method: "POST", token });
  check("Impersonate works, still on the demo", (jwt.decode(viewAs.json?.data?.accessToken ?? "") as { demo?: boolean })?.demo === true, viewAs.text.slice(0, 200));
  check("the live database is exactly as it was", (await counts()) === start, await counts());

  section("4 What it can reach");
  check("nothing was called", trapped === 0, String(trapped));
  const given = demoEnv(1, 2, live);
  check("it is given no live setting", !JSON.stringify(given).includes(MARK) && !JSON.stringify(given).includes(trapUrl));
  const probe = spawn(process.execPath, ["--no-env-file", "-e", `
    await import(${JSON.stringify(`${process.cwd()}/src/demo/child.ts`)});
    const out = [], t = ${JSON.stringify(trapUrl)}, port = Number(new URL(t).port);
    const http = (await import("http")).default, net = (await import("net")).default, tls = (await import("tls")).default, https = await import("https"), axios = (await import("axios")).default;
    const { request } = await import("http");
    const tries = { fetch: () => fetch(t), out: () => fetch("https://example.com"), axios: () => axios.get(t), axiosFetch: () => axios.get(t, { adapter: "fetch" }), http: () => new Promise((r, j) => http.get(t, r).on("error", j)), named: () => new Promise((r, j) => request(t, r).on("error", j).end()),
      https: () => new Promise((r, j) => https.get("https://example.com", r).on("error", j)), net: () => new Promise((r, j) => net.connect(port, "127.0.0.1", r).on("error", j)), socket: () => new Promise((r, j) => new net.Socket().connect({ port, host: "127.0.0.1" }, r).on("error", j)), tls: () => new Promise((r, j) => tls.connect(443, "example.com", r).on("error", j)), ws: () => new Promise((r, j) => { const w = new WebSocket(t.replace("http", "ws")); w.onopen = r; w.onerror = j; }) };
    for (const [k, f] of Object.entries(tries)) out.push(k + "=" + (await Promise.resolve().then(f).then(() => "WENT", () => "refused")));
    console.log(out.join(" ")); process.exit(0);`], { env: demoEnv(1, 2, live), stdio: ["pipe", "pipe", "inherit"] });
  const said = await new Promise<string>((r) => { let out = ""; probe.stdout!.on("data", (d) => { out += d; }); probe.once("exit", () => r(out.trim())); setTimeout(() => probe.kill(), 30_000).unref(); });
  check(`every way of calling out is refused: ${said}`, said.split(" ").length === 11 && !said.includes("WENT") && trapped === 0);
  const wrong = spawnSync(process.execPath, ["--no-env-file", "src/index.ts"], { env: { ...given, MONGODB_URI: uri }, timeout: 15_000 });
  check("given another database, it does not start", wrong.status === 1);

  const [kid] = kids(); check("it is running beside the server", kids().length >= 2 && kid);
  const all = kids(); server!.kill("SIGKILL"); await wait(4000);
  check("the server killed outright: the demo and its database go too", all.every((k) => spawnSync("kill", ["-0", k]).status !== 0));
  const kept = folders().filter((f) => !before.has(f) && /^demo-db-/.test(f)); check("its data is gone", kept.length === 0, kept.join(" "));
  await boot({ DEMO_INSIDE: "off" });
  check("DEMO_INSIDE=off: not there", (await ask(`${DEMO}/auth/sso-login`, { method: "POST", token: pass(), body: {} })).status === 404);
} catch (err) { failures++; console.error(err); } finally { server!.kill("SIGKILL"); trap.close(); await mongoose.disconnect(); }
console.log(`\n${checks - failures}/${checks} passed`);
process.exit(failures ? 1 : 0);
