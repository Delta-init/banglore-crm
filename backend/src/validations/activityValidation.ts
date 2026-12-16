import { z } from "zod";

/* Time spent in the CRM (2026-12-16, from the Sales CRM). */

const objectId = z.string().regex(/^[a-f\d]{24}$/i, "Invalid id");
/** Query strings arrive as "" when a filter is cleared — that means "no filter". */
const optionalQuery = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((v) => (v === "" || v === undefined ? undefined : v), schema.optional());

// POST /activity/heartbeat — sent every minute by the website.
export const heartbeatSchema = z.object({ active: z.boolean() }).strict();

// GET /activity/time-spent — days in India time, "YYYY-MM-DD", at most a year apart (active minutes are kept a year).
const dayKey = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "a date (YYYY-MM-DD)");
export const timeSpentQuery = z
  .object({
    from: dayKey,
    to: dayKey,
    teamId: optionalQuery(objectId),
    search: optionalQuery(z.string().trim().max(100)),
  })
  .refine((q) => q.from <= q.to, { message: "'from' must be before 'to'", path: ["from"] })
  .refine((q) => Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`) <= 366 * 86_400_000, {
    message: "At most a year at a time",
    path: ["to"],
  });
