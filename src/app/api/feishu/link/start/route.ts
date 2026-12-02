import { NextResponse } from "next/server";

import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import {
  createLinkAttempt, FEISHU_LINK_COOKIE, feishuAuthorizeUrl, feishuResult,
  getFeishuAppOrigin, getFeishuConfig, linkCookieOptions, logFeishuFailure,
} from "@/lib/feishu";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const config = getFeishuConfig();
  const appOrigin = config?.appOrigin ?? getFeishuAppOrigin();
  try {
    const session = await auth();
    if (!session?.user?.id) {
      // A relative Location works without AUTH_URL and never trusts the
      // container's Host. NextResponse.redirect requires an absolute URL.
      return new NextResponse(null, {
        status: 302,
        headers: {
          Location: appOrigin ? new URL("/login", appOrigin).href : "/login",
          "Cache-Control": "no-store",
        },
      });
    }
    if (!config) return feishuResult(appOrigin, "not_configured");

    const existing = await prisma.feishuAccount.findUnique({
      where: { userId: session.user.id }, select: { id: true },
    });
    if (existing) return feishuResult(config.appOrigin, "already_linked");

    const attempt = createLinkAttempt(session.user.id);
    const response = NextResponse.redirect(feishuAuthorizeUrl(config, attempt.state, attempt.challenge), {
      status: 302, headers: { "Cache-Control": "no-store" },
    });
    response.cookies.set(FEISHU_LINK_COOKIE, attempt.cookie, linkCookieOptions(config.appOrigin));
    return response;
  } catch (error) {
    logFeishuFailure(error, "start_failed");
    return feishuResult(appOrigin, "failed");
  }
}
