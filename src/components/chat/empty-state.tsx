"use client";

import type { FileUIPart } from "ai";
import type { DocPart } from "@/lib/chat-message";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { Composer } from "@/components/chat/composer";
import { MobileNav } from "@/components/chat/mobile-nav";
import { ModelPicker, useReasoningLevel } from "@/components/chat/model-picker";
import { storePendingMessage, takePendingMessage } from "@/lib/pending-message";

export function EmptyState({
  allowedModels,
  defaultModel,
}: {
  allowedModels: string[];
  defaultModel: string;
}) {
  const router = useRouter();
  const reasoningLevel = useReasoningLevel();
  const [model, setModel] = useState(defaultModel);
  const [creating, setCreating] = useState(false);
  const [webSearch, setWebSearch] = useState(false);
  const [imageMode, setImageMode] = useState(false);

  async function handleSend(text: string, files: FileUIPart[], docs: DocPart[]) {
    if (creating) return false;
    setCreating(true);
    let pendingId: string | undefined;
    try {
      const res = await fetch("/api/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model }),
      });
      const conversation = await res.json().catch(() => null);
      if (!res.ok || typeof conversation?.id !== "string" || !conversation.id) {
        throw new Error(typeof conversation?.error === "string" && conversation.error.trim()
          ? conversation.error : "Could not start a new chat");
      }
      // Memory carries large attachments across client navigation; storage is
      // only a best-effort backup if navigation becomes a full page load.
      pendingId = conversation.id;
      storePendingMessage(conversation.id, { text, files, docs, webSearch, imageMode, reasoningLevel });
      // ?search=1 carries the globe's state into the new conversation.
      router.push(`/chat/${conversation.id}${webSearch ? "?search=1" : ""}`);
      // The sidebar's list comes from the (unchanged) layout above this page
      // — navigating alone won't re-fetch it, so force a refresh too.
      router.refresh();
      return true;
    } catch (err) {
      if (pendingId) takePendingMessage(pendingId);
      toast.error(err instanceof Error && err.message ? err.message : "Could not start a new chat");
      return false;
    } finally {
      setCreating(false);
    }
  }

  return (
    <>
      <header className="surface-sidebar bg-sidebar flex shrink-0 items-center gap-2 border-b px-2 py-1 md:hidden">
        <MobileNav />
        <span className="font-ui text-sm font-medium">Chatbot</span>
      </header>
      {/* A single child in a reversed scroll container keeps Send in view
          when the keyboard leaves too little room for the heading. */}
      <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col-reverse overflow-y-auto">
        <div className="my-auto space-y-4 p-3 md:space-y-6 md:p-6">
          <h1 className="motion-block-in font-ui text-center text-2xl font-medium tracking-tight">What can I help with?</h1>
          <div className="motion-stagger space-y-3">
            <div className="flex justify-center gap-2">
              <ModelPicker
                models={allowedModels}
                value={model}
                onChange={setModel}
                level={reasoningLevel}
                disabled={creating}
              />
            </div>
            <Composer
              onSend={handleSend}
              disabled={creating}
              placeholder="Message Chatbot…"
              webSearch={webSearch}
              onWebSearchChange={setWebSearch}
              imageMode={imageMode}
              onImageModeChange={setImageMode}
            />
          </div>
        </div>
      </div>
    </>
  );
}
