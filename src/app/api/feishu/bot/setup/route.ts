import { NextResponse } from "next/server";
import QRCode from "qrcode";

import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { getFeishuAppOrigin } from "@/lib/feishu";
import {
  beginFeishuBotSetup, FeishuBotError, isBotUserConflict, logFeishuBotFailure,
  pollFeishuBotSetup, withBotAccountLock,
} from "@/lib/feishu-bot";
import { decryptSecret, encryptSecret, getBotEncryptionKey } from "@/lib/feishu-bot-crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function json(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function authorize(req?: Request) {
  const session = await auth();
  if (!session?.user?.id) return { response: json({ error: "Unauthorized" }, 401) };
  const key = getBotEncryptionKey();
  if (!key) return { response: json({ error: "Feishu bots are not set up" }, 503) };
  if (req) {
    const appOrigin = getFeishuAppOrigin();
    const origin = req.headers.get("Origin");
    if (origin !== null && appOrigin && origin !== appOrigin) {
      return { response: json({ error: "Forbidden" }, 403) };
    }
  }
  return { userId: session.user.id, key };
}

export async function POST(req: Request) {
  try {
    const access = await authorize(req);
    if (access.response) return access.response;
    const { userId, key } = access;
    const setup = await withBotAccountLock(userId, async (tx) => {
      if (await tx.feishuBot.findUnique({ where: { userId }, select: { id: true } })) return null;
      const existing = await tx.feishuBotSetup.findUnique({ where: { userId } });
      if (existing && existing.expiresAt.getTime() > Date.now() + 30_000) return existing;
      await tx.feishuBotSetup.deleteMany({ where: { userId } });
      // Holding the account lock prevents simultaneous starts issuing competing QRs.
      const begin = await beginFeishuBotSetup();
      const now = Date.now();
      return tx.feishuBotSetup.create({ data: {
        userId, deviceCodeEnc: encryptSecret(begin.deviceCode, key), qrUrl: begin.qrUrl,
        intervalSec: begin.intervalSec,
        nextPollAt: new Date(now + begin.intervalSec * 1000),
        expiresAt: new Date(now + begin.expiresInSec * 1000),
      } });
    });
    if (!setup) return json({ error: "A Feishu bot already exists" }, 409);
    const qr = await QRCode.toDataURL(setup.qrUrl, { width: 320, margin: 4 });
    return json({ status: "pending", qr, expiresAt: setup.expiresAt.toISOString(), pollEverySec: setup.intervalSec });
  } catch (error) {
    logFeishuBotFailure(error, "setup_failed");
    return json({ error: "Unable to create Feishu bot setup" }, 500);
  }
}

export async function GET() {
  try {
    const access = await authorize();
    if (access.response) return access.response;
    const { userId, key } = access;
    if (await prisma.feishuBot.findUnique({ where: { userId }, select: { id: true } })) return json({ status: "created" });
    const setup = await prisma.feishuBotSetup.findUnique({ where: { userId } });
    if (!setup) return json({ status: "none" });
    // Delete by attempt ID so a late response cannot erase a replacement QR.
    const discard = () => prisma.feishuBotSetup.deleteMany({ where: { id: setup.id, userId } });
    const now = new Date();
    if (setup.expiresAt <= now) {
      await discard();
      return json({ status: "expired" });
    }
    if (now < setup.nextPollAt) return json({ status: "pending" });
    const nextPollAt = new Date(now.getTime() + setup.intervalSec * 1000);
    const claimed = await prisma.feishuBotSetup.updateMany({
      where: { id: setup.id, userId, nextPollAt: { lte: now, equals: setup.nextPollAt } },
      data: { nextPollAt },
    });
    if (claimed.count !== 1) return json({ status: "pending" });

    let result;
    try {
      result = await pollFeishuBotSetup(decryptSecret(setup.deviceCodeEnc, key));
    } catch (error) {
      logFeishuBotFailure(error, "poll_failed");
      if (error instanceof FeishuBotError && error.reason === "registration_request") return json({ status: "pending" });
      await discard();
      return json({ status: "failed" });
    }
    switch (result.status) {
      case "authorization_pending":
        return json({ status: "pending" });
      case "slow_down": {
        const intervalSec = Math.min(30, setup.intervalSec + 5);
        await prisma.feishuBotSetup.updateMany({
          where: { id: setup.id, userId, nextPollAt },
          data: { intervalSec, nextPollAt: new Date(Date.now() + intervalSec * 1000) },
        });
        return json({ status: "pending" });
      }
      case "access_denied":
        await discard();
        return json({ status: "denied" });
      case "expired_token":
        await discard();
        return json({ status: "expired" });
      case "success":
        try {
          const credentials = result.credentials;
          if (credentials.user_info.tenant_brand !== "feishu") {
            await discard();
            return json({ status: "unsupported" });
          }
          const status = await withBotAccountLock(userId, async (tx) => {
            // Consuming the attempt in the same transaction prevents cancelled
            // or replaced attempts from resurrecting a bot after the poll returns.
            const consumed = await tx.feishuBotSetup.deleteMany({ where: { id: setup.id, userId } });
            if (consumed.count !== 1) {
              return await tx.feishuBot.findUnique({ where: { userId }, select: { id: true } }) ? "created" : "none";
            }
            await tx.feishuBot.create({ data: {
              userId, appId: credentials.client_id,
              appSecretEnc: encryptSecret(credentials.client_secret, key),
              ownerOpenId: credentials.user_info.open_id,
            } });
            return "created";
          });
          return json({ status });
        } catch (error) {
          await discard();
          if (isBotUserConflict(error)) return json({ status: "created" });
          logFeishuBotFailure(error, "store_failed");
          return json({ status: "failed" });
        }
    }
  } catch (error) {
    logFeishuBotFailure(error, "poll_failed");
    return json({ status: "failed" }, 500);
  }
}

export async function DELETE(req: Request) {
  try {
    const access = await authorize(req);
    if (access.response) return access.response;
    await withBotAccountLock(access.userId, (tx) => tx.feishuBotSetup.deleteMany({ where: { userId: access.userId } }));
    return json({ ok: true });
  } catch (error) {
    logFeishuBotFailure(error, "cancel_failed");
    return json({ error: "Unable to cancel Feishu bot setup" }, 500);
  }
}
