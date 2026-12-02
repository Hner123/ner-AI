import { NextResponse } from "next/server";
import { z } from "zod";

import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { getFeishuAppOrigin } from "@/lib/feishu";
import { logFeishuBotFailure } from "@/lib/feishu-bot";
import { isFeishuBotEnabled } from "@/lib/feishu-bot-crypto";
import { forgetMemory } from "@/lib/feishu-worker/memory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const paramsSchema = z.object({ id: z.string().min(1).max(128) });

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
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
    const parsed = paramsSchema.safeParse(await params);
    if (!parsed.success) return NextResponse.json({ error: "Invalid memory ID" }, { status: 400, headers });
    await forgetMemory(prisma, session.user.id, parsed.data.id);
    return NextResponse.json({ ok: true }, { headers });
  } catch (error) {
    logFeishuBotFailure(error, "remove_failed");
    return NextResponse.json({ error: "Unable to remove memory" }, { status: 500, headers });
  }
}
