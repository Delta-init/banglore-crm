import { createECDH } from "node:crypto";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

/*
 * The demo's own copy of this server (2026-12-23, demo/inside.ts): the first thing index.ts loads, before any setting
 * is read. In the live server it does nothing. In the demo's process it refuses to go on with a database that is not
 * the demo's own, and refuses every connection that would leave this machine — so nothing a visitor presses can send
 * a message, place a call, take a payment or reach another system, whatever the code behind the button does.
 */
export const isDemoChild = (): boolean => process.env.DEMO_CHILD === "on";

/** Where people reach this server's API — for the links it hands out that a player or a picture opens by itself. */
export const apiPath = (): string => (isDemoChild() ? "/api/v1/in-demo" : "/api/v1");

const refused = (to: string) => Object.assign(new Error(`The demo reaches no other system (${to})`), { code: "ECONNREFUSED" });

/** Its own database is the one place it may connect to: not even this machine's other servers. */
const dbPort = /^mongodb:\/\/127\.0\.0\.1:(\d+)\//.exec(process.env.MONGODB_URI ?? "")?.[1] ?? "";
const mayReach = (host: string, port: string) => !!dbPort && host === "127.0.0.1" && port === dbPort;

/** Where a node http/https/net/tls call is going, from any of the shapes its arguments take. */
function goingTo(args: unknown[]): { host: string; port: string } {
  let host = "", port = "";
  const url = (u: URL) => { host = u.hostname; port = u.port; };
  for (const a of args.flat()) {
    if (a instanceof URL) url(a);
    else if (typeof a === "number") port ||= String(a);
    else if (typeof a === "string") { if (/^[a-z]+:\/\//i.test(a)) { try { url(new URL(a)); } catch { host = "?"; } } else if (/^\d+$/.test(a)) port ||= a; else host ||= a; }
    else if (a && typeof a === "object") {
      const o = a as { hostname?: unknown; host?: unknown; port?: unknown; path?: unknown };
      if (typeof o.host === "string" && o.host) host = o.host;
      if (typeof o.hostname === "string" && o.hostname) host = o.hostname;
      if (o.port !== undefined && o.port !== null) port = String(o.port);
    }
  }
  return { host, port };
}

function closeTheWayOut(): void {
  const urlTo = (u: string) => { try { const x = new URL(u); return { host: x.hostname, port: x.port }; } catch { return { host: "?", port: "" }; } };
  const check = (to: { host: string; port: string }) => { if (!mayReach(to.host, to.port)) throw refused(to.host || "?"); };
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request) => { throw refused(urlTo(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).host); },
    { preconnect: () => undefined },
  ) as typeof fetch;

  const guard = (owner: object, names: string[]) => {
    for (const name of names) {
      const o = owner as Record<string, (...a: unknown[]) => unknown>, real = o[name]!;
      o[name] = function (this: unknown, ...args: unknown[]) { check(goingTo(args)); return real.apply(this, args); };
    }
  };
  guard(http, ["request", "get"]); guard(https, ["request", "get"]);
  guard(net, ["connect", "createConnection"]); guard(net.Socket.prototype, ["connect"]); guard(tls, ["connect"]);
  globalThis.WebSocket = new Proxy(globalThis.WebSocket, { construct(_target, args) { throw refused(urlTo(String(args[0])).host); } });
}

if (isDemoChild()) {
  if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/demo-crm$/.test(process.env.MONGODB_URI ?? "")) {
    console.error("Demo: not started — its database is not the demo's own");
    process.exit(1);
  }
  closeTheWayOut();
  // Web push wants a pair of keys the moment it loads: a pair of the demo's own, that no browser has ever seen.
  const pair = createECDH("prime256v1"); pair.generateKeys();
  process.env.VAPID_PUBLIC_KEY = pair.getPublicKey("base64url"); process.env.VAPID_PRIVATE_KEY = Buffer.from(pair.getPrivateKey("hex").padStart(64, "0"), "hex").toString("base64url");
  // Started by the live server and gone with it, however that ends: the line between them closes.
  process.stdin.resume();
  for (const ev of ["end", "close", "error"]) process.stdin.once(ev, () => process.exit(0));
}
