"use client";

import type { FileUIPart } from "ai";
import type { DocPart } from "@/lib/chat-message";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { Composer } from "@/components/chat/composer";
import { ModelPicker } from "@/components/chat/model-picker";
import { storePendingMessage, takePendingMessage } from "@/lib/pending-message";

export function EmptyState({
  allowedModels,
  defaultModel,
}: {
  allowedModels: string[];
  defaultModel: string;
}) {
  const router = useRouter();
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
      storePendingMessage(conversation.id, { text, files, docs, webSearch, imageMode });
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
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center gap-6 p-6">
      <h1 className="motion-block-in font-ui text-2xl font-medium tracking-tight">What can I help with?</h1>
      <div className="motion-stagger w-full space-y-3">
        <div className="flex justify-center">
          <ModelPicker models={allowedModels} value={model} onChange={setModel} />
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
  );
}
