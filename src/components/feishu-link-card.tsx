"use client";

import { format, parseISO } from "date-fns";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import type { FeishuOutcome } from "@/lib/feishu";

const messages: Record<FeishuOutcome, string> = {
  linked: "Feishu account linked.",
  denied: "Linking was cancelled.",
  invalid_state: "The link attempt expired or didn't match. Please try again.",
  wrong_org: "That Feishu account is not in our organization.",
  in_use: "That Feishu account is already linked to another account here.",
  already_linked: "This account is already linked. Unlink it first.",
  failed: "Couldn't link Feishu. Please try again.",
  not_configured: "Feishu linking isn't set up yet.",
};

function httpsAvatar(value: string | null) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function FeishuLinkCard({ linked, outcome }: {
  linked: { name: string | null; avatarUrl: string | null; linkedAt: string } | null;
  outcome: FeishuOutcome | null;
}) {
  const router = useRouter();
  const shownOutcome = useRef<FeishuOutcome | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!outcome || shownOutcome.current === outcome) return;
    shownOutcome.current = outcome;
    if (outcome === "linked") toast.success(messages[outcome]);
    else toast.error(messages[outcome]);
    router.replace("/settings");
  }, [outcome, router]);

  async function unlink() {
    if (pending || !window.confirm("Unlink your Feishu account?")) return;
    setPending(true);
    try {
      const response = await fetch("/api/feishu/unlink", { method: "POST" });
      if (!response.ok) throw new Error("unlink_failed");
      toast.success("Feishu account unlinked.");
      router.refresh();
    } catch {
      toast.error("Couldn't unlink Feishu. Please try again.");
    } finally {
      setPending(false);
    }
  }

  const name = linked?.name?.trim() || "Feishu account";
  const avatarUrl = httpsAvatar(linked?.avatarUrl ?? null);

  return (
    <section className="space-y-4" aria-labelledby="feishu-heading">
      <div>
        <h2 id="feishu-heading" className="font-ui text-sm font-medium tracking-wide uppercase">Feishu</h2>
        <p className="text-muted-foreground mt-1 text-sm">
          Link your Feishu identity to your account here.
        </p>
      </div>
      <div className="space-y-3 rounded-md border p-4">
        {linked ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-center gap-3">
              <Avatar size="lg">
                {avatarUrl && <AvatarImage src={avatarUrl} alt="" referrerPolicy="no-referrer" />}
                <AvatarFallback>{Array.from(name)[0].toUpperCase()}</AvatarFallback>
              </Avatar>
              <div className="min-w-0">
                <p className="font-ui text-sm font-medium break-words">{name}</p>
                <p className="text-muted-foreground font-data text-xs">
                  Linked <time dateTime={linked.linkedAt}>{format(parseISO(linked.linkedAt.slice(0, 10)), "MMM d, yyyy")}</time> (UTC)
                </p>
              </div>
            </div>
            <Button
              variant="outline"
              className="text-destructive hover:text-destructive self-start sm:self-auto"
              disabled={pending}
              onClick={unlink}
            >
              {pending ? "Unlinking..." : "Unlink"}
            </Button>
          </div>
        ) : (
          <>
            <p className="text-muted-foreground font-ui text-sm">Not connected</p>
            <Button nativeButton={false} render={<a href="/api/feishu/link/start" />}>
              Link Feishu account
            </Button>
            <p className="text-muted-foreground text-sm">
              You&apos;ll be sent to Feishu. Scan the QR code with the Feishu app, or sign in, then approve.
            </p>
          </>
        )}
      </div>
    </section>
  );
}
