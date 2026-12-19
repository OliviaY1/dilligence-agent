import { verifyToken } from "@clerk/backend";
import type { Request, RequestHandler } from "express";

/**
 * Consultants sign in with Clerk. The frontend (another domain) sends the
 * session token as `Authorization: Bearer <token>`; no cookies.
 */

/** The signed-in Clerk user id, or null for a missing or invalid token. */
export async function userOf(req: Request): Promise<string | null> {
  const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  const secretKey = process.env.CLERK_SECRET_KEY?.trim();
  if (!token || !secretKey) return null;
  try {
    return (await verifyToken(token, { secretKey })).sub || null;
  } catch {
    return null;
  }
}

/** 401 unless signed in; the user id is then in res.locals.userId. */
export const requireUser: RequestHandler = async (req, res, next) => {
  const user = await userOf(req);
  if (!user) return res.status(401).json({ error: "Sign in required." });
  res.locals.userId = user;
  next();
};
