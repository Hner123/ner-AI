import "server-only";

import { z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

type FailureReason =
  | "registration_request" | "registration_response" | "unsupported_auth"
  | "setup_failed" | "poll_failed" | "store_failed" | "cancel_failed"
  | "remove_failed" | "user_missing";

export class FeishuBotError extends Error {
  constructor(readonly reason: FailureReason) {
    super(reason);
    this.name = "FeishuBotError";
  }
}

export function logFeishuBotFailure(error: unknown, fallback: FailureReason) {
  // Never log upstream bodies, Prisma errors, or attached causes.
  console.error(`[feishu-bot] ${error instanceof FeishuBotError ? error.reason : fallback}`);
}

const initSchema = z.object({ supported_auth_methods: z.array(z.string()) });
const beginSchema = z.object({
  device_code: z.string().min(1).max(4096),
  verification_uri_complete: z.string().max(2048).refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password
        && (url.host === "feishu.cn" || url.host.endsWith(".feishu.cn"));
    } catch {
      return false;
    }
  }),
  interval: z.number().finite().optional(),
  // Live response confirmed on 2026-12-02 uses expires_in; retain the older alias.
  expires_in: z.number().finite().optional(),
  expire_in: z.number().finite().optional(),
});
const pollErrorSchema = z.object({
  error: z.enum(["authorization_pending", "slow_down", "access_denied", "expired_token"]),
});
const credentialsSchema = z.object({
  client_id: z.string().regex(/^cli_[A-Za-z0-9]{8,64}$/),
  client_secret: z.string().min(1).max(256),
  user_info: z.object({
    open_id: z.string().min(1).max(128),
    tenant_brand: z.string().min(1).max(128),
  }),
});

async function registrationRequest(params: Record<string, string>) {
  let response: Response;
  try {
    response = await fetch("https://accounts.feishu.cn/oauth/v1/app/registration", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(10_000), cache: "no-store", redirect: "error",
    });
  } catch {
    throw new FeishuBotError("registration_request");
  }
  try {
    const body: unknown = await response.json();
    return { body, ok: response.ok };
  } catch (error) {
    throw new FeishuBotError(error instanceof SyntaxError ? "registration_response" : "registration_request");
  }
}

export async function beginFeishuBotSetup() {
  const init = await registrationRequest({ action: "init" });
  const methods = initSchema.safeParse(init.body);
  if (!init.ok || !methods.success) throw new FeishuBotError("registration_response");
  if (!methods.data.supported_auth_methods.includes("client_secret")) throw new FeishuBotError("unsupported_auth");
  const begin = await registrationRequest({
    action: "begin", archetype: "PersonalAgent", auth_method: "client_secret",
    request_user_info: "open_id tenant_brand",
  });
  const parsed = beginSchema.safeParse(begin.body);
  if (!begin.ok || !parsed.success) throw new FeishuBotError("registration_response");
  return {
    deviceCode: parsed.data.device_code,
    qrUrl: parsed.data.verification_uri_complete,
    intervalSec: Math.max(3, Math.min(30, Math.ceil(parsed.data.interval ?? 5))),
    // Deliberately cap the window at 15 minutes so the QR does not sit on screen for an hour.
    expiresInSec: Math.max(60, Math.min(900, Math.floor(parsed.data.expires_in ?? parsed.data.expire_in ?? 600))),
  };
}

export async function pollFeishuBotSetup(deviceCode: string) {
  const response = await registrationRequest({ action: "poll", device_code: deviceCode });
  // Feishu also returns ordinary pending states with a non-2xx HTTP status.
  const pending = pollErrorSchema.safeParse(response.body);
  if (pending.success) return { status: pending.data.error };
  const credentials = credentialsSchema.safeParse(response.body);
  if (!response.ok || !credentials.success) throw new FeishuBotError("registration_response");
  return { status: "success" as const, credentials: credentials.data };
}

export function isBotUserConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") return false;
  const target = z.union([z.string(), z.array(z.string())]).safeParse(error.meta?.target);
  const fields = target.success ? [target.data].flat() : [];
  const adapter = z.object({ cause: z.object({
    kind: z.literal("UniqueConstraintViolation"),
    constraint: z.object({ fields: z.array(z.string()).optional(), index: z.string().optional() }),
  }) }).safeParse(error.meta?.driverAdapterError);
  if (adapter.success) {
    fields.push(...(adapter.data.cause.constraint.fields ?? []));
    if (adapter.data.cause.constraint.index) fields.push(adapter.data.cause.constraint.index);
  }
  if (fields.includes("appId") || fields.includes("FeishuBot_appId_key")) return false;
  return fields.includes("userId") || fields.includes("FeishuBot_userId_key");
}

export async function withBotAccountLock<T>(userId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    // Serialize setup/start/cancel/remove and credential storage across processes.
    // Lock the account because there may not yet be a bot or setup row to lock.
    // FOR UPDATE blocks the FOR KEY SHARE taken by inserts referencing this
    // user (conversations and usage events), stalling chat while setup waits
    // on Feishu. NO KEY UPDATE still serializes bot operations without blocking
    // those inserts.
    const users = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
    if (!users.length) throw new FeishuBotError("user_missing");
    return work(tx);
  }, { timeout: 30_000 });
}
