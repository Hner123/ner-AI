import { NextResponse } from "next/server";

import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { getFeishuAppOrigin, logFeishuFailure } from "@/lib/feishu";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const headers = { "Cache-Control": "no-store" };
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
    }
    const appOrigin = getFeishuAppOrigin();
    const origin = req.headers.get("Origin");
    if (origin !== null && appOrigin && origin !== appOrigin) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403, headers });
    }

    // Session ownership and deleteMany make unlink both scoped and idempotent.
    await prisma.feishuAccount.deleteMany({ where: { userId: session.user.id } });
    return NextResponse.json({ ok: true }, { headers });
  } catch (error) {
    logFeishuFailure(error, "unlink_failed");
    return NextResponse.json({ error: "Unable to unlink Feishu account" }, { status: 500, headers });
  }
}
