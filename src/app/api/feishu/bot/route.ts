import { NextResponse } from "next/server";

import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { getFeishuAppOrigin } from "@/lib/feishu";
import { logFeishuBotFailure, withBotAccountLock } from "@/lib/feishu-bot";
import { isFeishuBotEnabled } from "@/lib/feishu-bot-crypto";
import { instructionsSchema } from "@/lib/feishu-worker/memory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: Request) {
  const headers = { "Cache-Control": "no-store" };
  try {
    const session = await auth();
    if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
    if (!isFeishuBotEnabled()) return NextResponse.json({ error: "Feishu bots are not set up" }, { status: 503, headers });
    const appOrigin = getFeishuAppOrigin();
    const origin = req.headers.get("Origin");
    if (origin !== null && appOrigin && origin !== appOrigin) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403, headers });
    }
    const parsed = instructionsSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Invalid instructions" }, { status: 400, headers });
    const updated = await prisma.feishuBot.updateMany({
      where: { userId: session.user.id }, data: { instructions: parsed.data.instructions || null },
    });
    if (!updated.count) return NextResponse.json({ error: "Feishu bot not found" }, { status: 404, headers });
    return NextResponse.json({ ok: true }, { headers });
  } catch (error) {
    logFeishuBotFailure(error, "store_failed");
    return NextResponse.json({ error: "Unable to save instructions" }, { status: 500, headers });
  }
}

export async function DELETE(req: Request) {
  const headers = { "Cache-Control": "no-store" };
  try {
    const session = await auth();
    if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
    if (!isFeishuBotEnabled()) return NextResponse.json({ error: "Feishu bots are not set up" }, { status: 503, headers });
    const appOrigin = getFeishuAppOrigin();
    const origin = req.headers.get("Origin");
    if (origin !== null && appOrigin && origin !== appOrigin) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403, headers });
    }
    const userId = session.user.id;
    await withBotAccountLock(userId, async (tx) => {
      await tx.feishuBotSetup.deleteMany({ where: { userId } });
      await tx.feishuBot.deleteMany({ where: { userId } });
    });
    return NextResponse.json({ ok: true }, { headers });
  } catch (error) {
    logFeishuBotFailure(error, "remove_failed");
    return NextResponse.json({ error: "Unable to remove Feishu bot" }, { status: 500, headers });
  }
}
