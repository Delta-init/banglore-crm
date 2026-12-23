import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import type { JwtPayload } from "../types/index.js";
import { isDemoChild } from "../demo/child.js";

/** A demo's own sign-ins say so: the website sends whoever holds one to the demo, never to the live server. */
const mark = <T extends object>(payload: T): T => (isDemoChild() ? { ...payload, demo: true } : payload);

export const signAccessToken = (payload: JwtPayload): string => {
  return jwt.sign(mark(payload), env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions["expiresIn"],
  });
};

export const signRefreshToken = (payload: JwtPayload): string => {
  return jwt.sign(mark(payload), env.JWT_REFRESH_SECRET, {
    expiresIn: env.JWT_REFRESH_EXPIRES_IN as jwt.SignOptions["expiresIn"],
  });
};

export const verifyAccessToken = (token: string): JwtPayload => {
  return jwt.verify(token, env.JWT_SECRET) as JwtPayload;
};

export const verifyRefreshToken = (token: string): JwtPayload => {
  return jwt.verify(token, env.JWT_REFRESH_SECRET) as JwtPayload;
};
