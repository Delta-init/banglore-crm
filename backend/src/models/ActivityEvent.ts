import mongoose, { Schema, type Types } from "mongoose";

/**
 * Everything a person does in the CRM, one line each (ported from the Draw CRM, 2026-12-12): a page opened and how
 * long they stayed, a call recording listened to and for how long, every save, delete, upload or export, and each
 * sign-in and sign-out. Who did what and to what — never the typed contents. Shown on the Activity page's Timeline
 * (Super Admin only). Kept 90 days.
 */
export type ActivityKind = "page" | "listen" | "action" | "export" | "sign";
export interface IActivityEvent {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  kind: ActivityKind;
  /** A page's path, or the request's route (POST /leads/:id/notes). */
  path: string;
  /** What it was, in words: "Changed · leads/:id", "Signed in", the page's path. */
  label: string;
  method?: string;
  status?: number;
  /** What it was done to, when the path names one. */
  target?: { type: string; id: string } | null;
  /** Page: seconds on it. Listen: seconds listened. */
  seconds?: number;
  /** Sign-ins: the device and address it came from. */
  detail?: string;
  createdAt: Date;
}

const activityEventSchema = new Schema<IActivityEvent>(
  {
    user:    { type: Schema.Types.ObjectId, ref: "User", required: true },
    kind:    { type: String, enum: ["page", "listen", "action", "export", "sign"], required: true },
    path:    { type: String, default: "", maxlength: 300 },
    label:   { type: String, default: "", maxlength: 200 },
    method:  { type: String, default: undefined },
    status:  { type: Number, default: undefined },
    target:  { type: new Schema({ type: String, id: String }, { _id: false }), default: null },
    seconds: { type: Number, default: undefined, min: 0 },
    detail:  { type: String, default: undefined, maxlength: 300 },
    createdAt: { type: Date, default: () => new Date() },
  },
  { versionKey: false }
);

activityEventSchema.index({ user: 1, createdAt: -1 });
activityEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 });

export const ActivityEvent = mongoose.model<IActivityEvent>("ActivityEvent", activityEventSchema);
