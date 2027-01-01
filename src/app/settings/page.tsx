import { ArrowLeftIcon, UsersIcon } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { DesignPicker } from "@/components/design-picker";
import { FeishuLinkCard } from "@/components/feishu-link-card";
import { FeishuBotCard } from "@/components/feishu-bot-card";
import { UsageSummary } from "@/components/usage-summary";
import { Button } from "@/components/ui/button";
import { getAdmin } from "@/lib/admin";
import { prisma } from "@/lib/db";
import { getFeishuConfig, type FeishuOutcome } from "@/lib/feishu";
import { isFeishuBotEnabled } from "@/lib/feishu-bot-crypto";
import { getUserUsage } from "@/lib/usage";

/** Open to every signed-in user, though only appearance is shown to everyone —
 *  token usage is admin-only. */
export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const session = await auth();
  if (!session?.user) redirect("/login");

  const admin = await getAdmin();
  // Fetched only for admins, rather than fetched-then-hidden: a member has no
  // use for it and shouldn't pay for the query either.
  const usage = admin ? await getUserUsage(session.user.id) : null;
  const feishuEnabled = getFeishuConfig() !== null;
  const linked = feishuEnabled ? await prisma.feishuAccount.findUnique({
    where: { userId: session.user.id },
    select: { name: true, avatarUrl: true, linkedAt: true },
  }) : null;
  let outcome: FeishuOutcome | null = null;
  const botEnabled = isFeishuBotEnabled();
  const [bot, pendingSetup] = botEnabled ? await Promise.all([
    prisma.feishuBot.findUnique({
      where: { userId: session.user.id },
      select: { appId: true, createdAt: true, lastConnectedAt: true, lastError: true, instructions: true },
    }),
    prisma.feishuBotSetup.findUnique({ where: { userId: session.user.id }, select: { id: true } }),
  ]) : [null, null];
  if (feishuEnabled) {
    const value = (await searchParams).feishu;
    switch (value) {
      case "linked":
      case "denied":
      case "invalid_state":
      case "wrong_org":
      case "in_use":
      case "already_linked":
      case "failed":
      case "not_configured":
        outcome = value;
    }
  }

  return (
    <main className="mx-auto w-full max-w-3xl flex-1 overflow-y-auto wrap-anywhere p-4 sm:p-6">
      <div className="motion-block-in mb-6 space-y-3">
        <Link
          href="/chat"
          className="text-muted-foreground hover:text-foreground font-ui inline-flex items-center gap-1.5 text-xs"
        >
          <ArrowLeftIcon className="size-4" />
          Back to chat
        </Link>
        <div>
          <h1 className="font-ui text-2xl font-medium tracking-tight">Settings</h1>
          <p className="text-muted-foreground font-data text-xs">
            Signed in as {session.user.email}
          </p>
        </div>
      </div>

      <div className="motion-block-in motion-step-1 space-y-8">
        {usage && <UsageSummary usage={usage} />}
        <DesignPicker />
        {feishuEnabled && (
          <FeishuLinkCard
            linked={linked ? { ...linked, linkedAt: linked.linkedAt.toISOString() } : null}
            outcome={outcome}
          />
        )}
        {botEnabled && (
          <FeishuBotCard
            key={bot?.appId ?? "no-bot"}
            bot={bot ? {
              appId: bot.appId, createdAt: bot.createdAt.toISOString(),
              lastConnectedAt: bot.lastConnectedAt?.toISOString() ?? null,
              lastError: bot.lastError !== null,
              instructions: bot.instructions,
            } : null}
            hasPendingSetup={pendingSetup !== null}
          />
        )}
      </div>

      {admin && (
        <div className="motion-block-in motion-step-2 mt-8 border-t pt-6">
          <h2 className="font-ui text-sm font-medium tracking-wide uppercase">Administration</h2>
          <p className="text-muted-foreground mt-1 mb-3 text-sm">
            Add people, set passwords, and see token usage across the shared gateway key.
          </p>
          <Button variant="outline" className="gap-2" render={<Link href="/admin" />}>
            <UsersIcon className="size-4" />
            Manage users
          </Button>
        </div>
      )}
    </main>
  );
}
