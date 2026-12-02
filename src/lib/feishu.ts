import "server-only";

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";

export const FEISHU_LINK_COOKIE = "feishu_link";
const LINK_TTL = 600;

export type FeishuConfig = {
  appId: string;
  appSecret: string;
  appOrigin: string;
  redirectUri: string;
  tenantKey?: string;
};

export type FeishuOutcome =
  | "linked" | "denied" | "invalid_state" | "wrong_org" | "in_use"
  | "already_linked" | "failed" | "not_configured";

type FailureReason =
  | "missing_auth_secret" | "token_request" | "token_response" | "token_rejected"
  | "identity_request" | "identity_response" | "identity_rejected"
  | "start_failed" | "callback_failed" | "unlink_failed" | "user_missing";

// Never attach upstream messages, response bodies, or causes to these errors:
// they can contain credentials and must not reach logs or redirect parameters.
export class FeishuError extends Error {
  constructor(readonly reason: FailureReason, readonly feishuCode?: number) {
    super(reason);
    this.name = "FeishuError";
  }
}

export function logFeishuFailure(error: unknown, fallback: FailureReason) {
  const reason = error instanceof FeishuError ? error.reason : fallback;
  const code = error instanceof FeishuError ? error.feishuCode : undefined;
  console.error(`[feishu-link] ${reason}${code === undefined ? "" : ` code=${code}`}`);
}

export function getFeishuAppOrigin(): string | null {
  const value = process.env.AUTH_URL?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    // AUTH_URL must be an origin; credentials, paths and query strings would
    // make the registered callback and the Origin check ambiguous.
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password
      || url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function getFeishuConfig(): FeishuConfig | null {
  const appId = process.env.FEISHU_APP_ID?.trim();
  const appSecret = process.env.FEISHU_APP_SECRET?.trim();
  const appOrigin = getFeishuAppOrigin();
  if (!appId || !appSecret || !appOrigin) return null;
  return {
    appId, appSecret, appOrigin,
    redirectUri: new URL("/api/feishu/link/callback", appOrigin).href,
    tenantKey: process.env.FEISHU_TENANT_KEY?.trim() || undefined,
  };
}

export function feishuResult(appOrigin: string | null, outcome: FeishuOutcome) {
  if (!appOrigin) {
    return NextResponse.json({ error: "Feishu linking is not configured" }, {
      status: 503, headers: { "Cache-Control": "no-store" },
    });
  }
  const url = new URL("/settings", appOrigin);
  url.searchParams.set("feishu", outcome);
  return NextResponse.redirect(url, { status: 303, headers: { "Cache-Control": "no-store" } });
}

export function linkCookieOptions(appOrigin: string | null) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: appOrigin !== null && new URL(appOrigin).protocol === "https:",
    path: "/api/feishu/link",
    maxAge: LINK_TTL,
  };
}

const attemptSchema = z.object({
  state: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  verifier: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  uid: z.string().min(1).max(256),
  exp: z.number().int().positive(),
}).strict();

function cookieKey() {
  const secret = process.env.AUTH_SECRET;
  if (!secret?.trim()) throw new FeishuError("missing_auth_secret");
  return createHmac("sha256", secret).update("feishu-link-cookie").digest();
}

export function equalState(left: string, right: string): boolean {
  // Hash first so the comparison always operates on equal-length buffers.
  return timingSafeEqual(
    createHash("sha256").update(left).digest(),
    createHash("sha256").update(right).digest(),
  );
}

export function createLinkAttempt(uid: string) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const payload = Buffer.from(JSON.stringify({
    state, verifier, uid, exp: Math.floor(Date.now() / 1000) + LINK_TTL,
  })).toString("base64url");
  const signature = createHmac("sha256", cookieKey()).update(payload).digest("base64url");
  return {
    state,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
    cookie: `${payload}.${signature}`,
  };
}

export function readLinkAttempt(value: string | undefined) {
  if (!value || value.length > 2048) return null;
  const parts = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!parts) return null;
  const [, payload, signature] = parts;
  const expected = createHmac("sha256", cookieKey()).update(payload).digest();
  const actual = Buffer.from(signature, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const decoded = Buffer.from(payload, "base64url");
    if (decoded.toString("base64url") !== payload || actual.toString("base64url") !== signature) return null;
    const parsed = attemptSchema.safeParse(JSON.parse(decoded.toString("utf8")));
    const now = Math.floor(Date.now() / 1000);
    if (!parsed.success || parsed.data.exp <= now || parsed.data.exp > now + LINK_TTL) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

export function feishuAuthorizeUrl(config: FeishuConfig, state: string, challenge: string) {
  const url = new URL("https://accounts.feishu.cn/open-apis/authen/v1/authorize");
  url.search = new URLSearchParams({
    client_id: config.appId,
    response_type: "code",
    redirect_uri: config.redirectUri,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  return url;
}

const envelopeSchema = z.object({ code: z.number().optional() });
const tokenSchema = z.object({ code: z.literal(0).optional(), access_token: z.string().min(1) });
const identitySchema = z.object({
  code: z.literal(0),
  data: z.object({
    open_id: z.string().min(1),
    union_id: z.string().min(1).nullish(),
    tenant_key: z.string().min(1),
    name: z.string().nullish(),
    avatar_url: z.string().nullish(),
  }),
});

async function feishuRequest(url: URL, init: RequestInit, stage: "token" | "identity") {
  try {
    const response = await fetch(url, {
      ...init, signal: AbortSignal.timeout(10_000), cache: "no-store", redirect: "error",
    });
    const body: unknown = await response.json();
    const envelope = envelopeSchema.safeParse(body);
    if (!envelope.success) throw new FeishuError(`${stage}_response`);
    if (envelope.data.code !== undefined && envelope.data.code !== 0) {
      throw new FeishuError(`${stage}_rejected`, envelope.data.code);
    }
    if (!response.ok) throw new FeishuError(`${stage}_response`, envelope.data.code);
    return body;
  } catch (error) {
    if (error instanceof FeishuError) throw error;
    throw new FeishuError(`${stage}_request`);
  }
}

export async function exchangeCodeForIdentity(config: FeishuConfig, code: string, verifier: string) {
  const token = tokenSchema.safeParse(await feishuRequest(
    new URL("https://accounts.feishu.cn/oauth/v3/token"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        grant_type: "authorization_code", client_id: config.appId,
        client_secret: config.appSecret, code, redirect_uri: config.redirectUri,
        code_verifier: verifier,
      }),
    },
    "token",
  ));
  if (!token.success) throw new FeishuError("token_response", 0);

  // The token lives only in this call and is discarded after reading identity.
  const identity = identitySchema.safeParse(await feishuRequest(
    new URL("https://open.feishu.cn/open-apis/authen/v1/user_info"),
    { method: "GET", headers: { Authorization: `Bearer ${token.data.access_token}` } },
    "identity",
  ));
  if (!identity.success) throw new FeishuError("identity_response", 0);
  const data = identity.data.data;
  return {
    openId: data.open_id, unionId: data.union_id ?? null, tenantKey: data.tenant_key,
    name: data.name ?? null, avatarUrl: data.avatar_url ?? null,
  };
}
