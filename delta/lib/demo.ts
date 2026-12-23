/*
 * The demo (2026-12-23): somebody who came from Root's demo is signed in here as the Super Admin of a made-up CRM.
 * Same website; their sign-in says "demo", and everything the app asks then goes to the demo inside the API
 * (backend/src/demo) instead of the live one. Read from the sign-in on every call, so a page can never be left asking
 * the wrong one. The live API refuses a demo sign-in, and the demo refuses a live one.
 */
export const LIVE_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:5000/api/v1";
export const DEMO_BASE = `${LIVE_BASE.replace(/\/+$/, "")}/in-demo`;

export function isDemoToken(token: string | null | undefined): boolean {
  if (!token) return false;
  try {
    const part = token.split(".")[1] ?? "";
    return JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))).demo === true;
  } catch {
    return false;
  }
}

/** Is whoever is signed in on this browser a demo visitor. */
export const inDemo = (): boolean => typeof window !== "undefined" && isDemoToken(localStorage.getItem("accessToken"));

/** Where this person's calls go: the live API, or the demo. */
export const apiBase = (): string => (inDemo() ? DEMO_BASE : LIVE_BASE);

/** The live line's path and settings, the same way. The demo's goes over plain requests, which its door passes on. */
export function socketOptions(): { path?: string; transports: ("websocket" | "polling")[] } {
  return inDemo() ? { path: "/api/v1/in-demo/socket.io", transports: ["polling"] } : { transports: ["websocket", "polling"] };
}
