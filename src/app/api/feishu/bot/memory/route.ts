import { NextResponse } from "next/server";

import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { getFeishuAppOrigin } from "@/lib/feishu";
import { logFeishuBotFailure } from "@/lib/feishu-bot";
import { isFeishuBotEnabled } from "@/lib/feishu-bot-crypto";
import { clearMemories, listMemories } from "@/lib/feishu-worker/memory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function json(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function authorize(req?: Request) {
  const session = await auth();
  if (!session?.user?.id) return { response: json({ error: "Unauthorized" }, 401) };
  if (!isFeishuBotEnabled()) return { response: json({ error: "Feishu bots are not set up" }, 503) };
  if (req) {
    const appOrigin = getFeishuAppOrigin();
    const origin = req.headers.get("Origin");
    if (origin !== null && appOrigin && origin !== appOrigin) {
      return { response: json({ error: "Forbidden" }, 403) };
    }
  }
  return { userId: session.user.id };
}

export async function GET() {
  try {
    const access = await authorize();
    if (access.response) return access.response;
    return json({ memories: await listMemories(prisma, access.userId) });
  } catch (error) {
    logFeishuBotFailure(error, "store_failed");
    return json({ error: "Unable to load memories" }, 500);
  }
}

export async function DELETE(req: Request) {
  try {
    const access = await authorize(req);
    if (access.response) return access.response;
    await clearMemories(prisma, access.userId);
    return json({ ok: true });
  } catch (error) {
    logFeishuBotFailure(error, "remove_failed");
    return json({ error: "Unable to clear memories" }, 500);
  }
}
