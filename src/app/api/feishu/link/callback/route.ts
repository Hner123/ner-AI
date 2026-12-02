import { type NextRequest } from "next/server";
import { z } from "zod";

import { auth } from "@/auth";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  equalState, exchangeCodeForIdentity, FEISHU_LINK_COOKIE, FeishuError,
  feishuResult, getFeishuAppOrigin, getFeishuConfig, linkCookieOptions,
  logFeishuFailure, readLinkAttempt, type FeishuOutcome,
} from "@/lib/feishu";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const adapterConstraintSchema = z.object({
  cause: z.object({
    kind: z.literal("UniqueConstraintViolation"),
    constraint: z.object({
      fields: z.array(z.string()).optional(),
      index: z.string().optional(),
    }),
  }),
});

export async function GET(req: NextRequest) {
  const config = getFeishuConfig();
  const appOrigin = config?.appOrigin ?? getFeishuAppOrigin();
  const finish = (outcome: FeishuOutcome) => {
    const response = feishuResult(appOrigin, outcome);
    // Expire the original path, including on failures and disabled config.
    response.cookies.set(FEISHU_LINK_COOKIE, "", {
      ...linkCookieOptions(appOrigin), maxAge: 0,
    });
    return response;
  };

  try {
    if (!config) return finish("not_configured");
    const session = await auth();
    if (!session?.user?.id) return finish("invalid_state");
    const attempt = readLinkAttempt(req.cookies.get(FEISHU_LINK_COOKIE)?.value);
    if (!attempt || attempt.uid !== session.user.id) return finish("invalid_state");

    // Only read query parameters from the request URL; all destinations use
    // the configured public origin because Caddy forwards to localhost.
    const params = req.nextUrl.searchParams;
    const state = params.get("state");
    if (!state || !equalState(state, attempt.state)) return finish("invalid_state");
    if (params.has("error")) return finish("denied");
    const code = params.get("code");
    if (!code || !code.trim() || code.length > 512) return finish("failed");

    const identity = await exchangeCodeForIdentity(config, code, attempt.verifier);
    if (config.tenantKey && config.tenantKey !== identity.tenantKey) return finish("wrong_org");

    // JWT sessions can outlive deleted accounts. Never create a User here;
    // the FK also protects against deletion between this check and the insert.
    const user = await prisma.user.findUnique({
      where: { id: session.user.id }, select: { id: true },
    });
    if (!user) throw new FeishuError("user_missing");
    await prisma.feishuAccount.create({ data: { userId: session.user.id, ...identity } });
    return finish("linked");
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const target = z.union([z.string(), z.array(z.string())]).safeParse(error.meta?.target);
      const fields = target.success ? [target.data].flat() : [];
      // Prisma 7's pg adapter reports the constraint inside driverAdapterError
      // instead of meta.target. Read only its field/index names, never its message.
      const adapter = adapterConstraintSchema.safeParse(error.meta?.driverAdapterError);
      if (adapter.success) {
        fields.push(...(adapter.data.cause.constraint.fields ?? []));
        if (adapter.data.cause.constraint.index) fields.push(adapter.data.cause.constraint.index);
      }
      if (fields.includes("openId") || fields.includes("FeishuAccount_openId_key")) return finish("in_use");
      if (fields.includes("userId") || fields.includes("FeishuAccount_userId_key")) return finish("already_linked");
    }
    logFeishuFailure(error, "callback_failed");
    return finish("failed");
  }
}
