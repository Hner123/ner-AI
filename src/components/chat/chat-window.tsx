"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type FileUIPart } from "ai";
import { ArrowDownIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Composer } from "@/components/chat/composer";
import { MessageBubble } from "@/components/chat/message-bubble";
import { MobileNav } from "@/components/chat/mobile-nav";
import { ChatPickers, useReasoningLevel } from "@/components/chat/model-picker";
import { TypingIndicator } from "@/components/chat/typing-indicator";
import { Button } from "@/components/ui/button";
import type { ChatUIMessage, DocPart } from "@/lib/chat-message";
import { takePendingMessage, type PendingMessage } from "@/lib/pending-message";

function turnOptions({
  webSearch = false,
  imageMode = false,
  reasoningLevel = "auto",
}: Pick<PendingMessage, "webSearch" | "imageMode" | "reasoningLevel">) {
  return {
    webSearch,
    imageMode,
    ...(!imageMode && reasoningLevel !== "auto" && { reasoningLevel }),
  };
}

export function ChatWindow({
  conversationId,
  title,
  model,
  allowedModels,
  initialMessages,
  initialWebSearch = false,
}: {
  conversationId: string;
  title: string;
  model: string;
  allowedModels: string[];
  initialMessages: ChatUIMessage[];
  initialWebSearch?: boolean;
}) {
  const router = useRouter();
  const [initialIds] = useState(() => new Set(initialMessages.map((m) => m.id)));
  const reasoningLevel = useReasoningLevel();
  const [currentModel, setCurrentModel] = useState(model);
  const [webSearch, setWebSearch] = useState(initialWebSearch);
  // Off by default: turning it on withholds the spreadsheet/document tools,
  // which is the only way the gateway will offer image generation.
  const [imageMode, setImageMode] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  // Whether the reader is sitting at the bottom. A ref, not state: it changes
  // on every scroll event and nothing renders from it directly.
  const followingRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const [visibleCount, setVisibleCount] = useState(40);
  const historyAnchor = useRef<{ height: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const el = scrollerRef.current;
    const anchor = historyAnchor.current;
    if (el && anchor) el.scrollTop = anchor.top + el.scrollHeight - anchor.height;
    historyAnchor.current = null;
  }, [visibleCount]);

  const { messages, sendMessage, setMessages, status, stop, regenerate, error } = useChat<ChatUIMessage>({
    id: conversationId,
    messages: initialMessages,
    // Batch tokens so Markdown/layout work runs at most about 20 times/second.
    throttle: 50,
    transport: new DefaultChatTransport({ api: "/api/chat" }),
    onError: (err) => toast.error(err.message || "Something went wrong"),
    // The server auto-titles the conversation (and bumps its recency) once
    // the reply finishes — refresh so the sidebar picks that up.
    onFinish: () => router.refresh(),
  });

  const options = turnOptions({ webSearch, imageMode, reasoningLevel });

  function handleRegenerate() {
    // Regenerate and retry ignore composer toggles. Only an explicit
    // reasoning level adds a request body.
    void regenerate(reasoningLevel === "auto" ? undefined : { body: { reasoningLevel } });
  }

  function handleSend(
    text: string,
    files: FileUIPart[],
    docs: DocPart[],
    body = options,
  ) {
    // Built as explicit parts (rather than sendMessage's text/files shorthand)
    // so attached documents can travel as data parts alongside the text.
    const parts: ChatUIMessage["parts"] = [
      ...files,
      ...docs.map((doc) => ({ type: "data-doc" as const, data: doc })),
    ];
    if (text) parts.push({ type: "text", text });
    if (parts.length === 0) return;
    sendMessage({ parts }, { body });
  }

  function handleEditMessage(index: number, newText: string) {
    const original = messages[index];
    if (!original) return;

    // Anything that isn't the text — attached images, extracted documents —
    // is carried over. Rebuilding the turn from the new wording alone would
    // quietly drop the very file the question was about.
    const keptParts = original.parts.filter((part) => part.type !== "text");
    const parts = [...keptParts, { type: "text" as const, text: newText }];

    // Everything from this turn onwards goes: the replies that followed were
    // answers to the old wording, and leaving them would read as though the
    // model had responded to something nobody asked.
    setMessages(messages.slice(0, index));
    sendMessage(
      { parts },
      { body: { ...options, editing: true } },
    );
  }

  // Take once from memory (or the reload backup), before sending, so StrictMode
  // cannot replay the first message or retain its large attachment payload.
  useEffect(() => {
    const pending = takePendingMessage(conversationId);
    if (pending) {
      handleSend(pending.text, pending.files, pending.docs ?? [], turnOptions(pending));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  useEffect(() => {
    // Only chase the bottom if that's where the reader already is. Scrolling
    // unconditionally meant every streamed chunk yanked the viewport down, so
    // reading back over a long reply while it was still being written was
    // impossible.
    const last = messages[messages.length - 1];
    // Sending is an explicit "show me the newest", so rejoin the bottom even
    // if they had scrolled away.
    if (last?.role === "user") followingRef.current = true;
    if (!followingRef.current) return;
    // Instant, deliberately. An animated scroll keeps firing scroll events with
    // positions near the bottom while it runs — so "is the reader at the
    // bottom?" reads true throughout — and it overrides the wheel mid-gesture.
    bottomRef.current?.scrollIntoView({ behavior: "auto" });
  }, [messages, status]);

  const streaming = status === "submitted" || status === "streaming";
  // Keep the complete SDK history for model context and edit/regenerate;
  // only the displayed list is batched.
  const firstVisible = Math.max(0, messages.length - visibleCount);
  // Switchable at any point in a thread, not just on an empty one: the model
  // lives on the conversation and only decides who answers NEXT, so earlier
  // replies stay exactly as they were. Held shut only while a reply is in
  // flight — that request already went out under the old model, and the picker
  // shouldn't claim otherwise mid-stream.
  const canChangeModel = !streaming;
  const showPendingBubble =
    status === "submitted" && messages[messages.length - 1]?.role !== "assistant";

  function stopFollowing() {
    if (!followingRef.current) return;
    followingRef.current = false;
    setShowJump(true);
  }

  function handleScroll() {
    const el = scrollerRef.current;
    if (!el) return;
    // A threshold rather than an exact match: smooth scrolling and sub-pixel
    // heights mean "at the bottom" is never precisely zero.
    const fromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = fromBottom < 80;
    followingRef.current = atBottom;
    setShowJump(!atBottom);
  }

  function jumpToLatest() {
    followingRef.current = true;
    setShowJump(false);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    bottomRef.current?.scrollIntoView({ behavior: reduced ? "auto" : "smooth" });
  }

  async function changeModel(next: string) {
    setCurrentModel(next);
    await fetch(`/api/conversations/${conversationId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: next }),
    });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="surface-header flex shrink-0 items-center gap-1 border-b p-1 md:gap-3 md:p-3">
        <MobileNav />
        <h1 className="min-w-0 flex-1 truncate font-ui text-[13px] font-medium">{title}</h1>
        <ChatPickers
          level={reasoningLevel}
          models={allowedModels}
          value={currentModel}
          onChange={changeModel}
          disabled={!canChangeModel}
        />
        <Button
          nativeButton={false}
          render={<Link href="/chat" prefetch={false} />}
          variant="ghost"
          size="icon"
          className="md:hidden"
          aria-label="New chat"
        >
          <PlusIcon className="size-5" />
        </Button>
      </header>

      <div
        ref={scrollerRef}
        onScroll={handleScroll}
        // Scrolling up is an explicit request to stay put, taken directly from
        // the gesture rather than inferred from a position the next streamed
        // chunk would overwrite.
        onWheel={(e) => {
          if (e.deltaY < 0) stopFollowing();
        }}
        onTouchMove={stopFollowing}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-2 md:gap-6 md:p-4">
          {firstVisible > 0 && (
            <button
              type="button"
              className="text-muted-foreground hover:text-foreground self-center rounded-md border px-3 py-2 text-sm"
              onClick={() => {
                const el = scrollerRef.current;
                if (el) historyAnchor.current = { height: el.scrollHeight, top: el.scrollTop };
                followingRef.current = false;
                setShowJump(true);
                setVisibleCount((count) => count + 40);
              }}
            >
              Show earlier messages ({firstVisible})
            </button>
          )}
          {messages.slice(firstVisible).map((m, visibleIndex) => (
            <MessageBubble
              key={m.id}
              message={m}
              // Skip opening history and older paged-in turns. Assistants take
              // over from the pending bubble, which already made the entrance.
              animateIn={
                m.role === "user" &&
                !initialIds.has(m.id) &&
                firstVisible + visibleIndex >= messages.length - 2
              }
              // Regeneration replaces the newest reply; offering it on an older
              // one would strand every turn recorded after it.
              onRegenerate={
                m.role === "assistant" && firstVisible + visibleIndex === messages.length - 1 && !streaming
                  ? handleRegenerate
                  : undefined
              }
              onEdit={
                m.role === "user" && !streaming
                  ? (text) => handleEditMessage(firstVisible + visibleIndex, text)
                  : undefined
              }
              busy={streaming}
            />
          ))}
          {showPendingBubble && (
            // The request is in flight but no assistant message exists yet, so
            // there's no bubble to hold a typing indicator — without this, the
            // gap between hitting send and the stream opening shows nothing.
            // Once the stream's `start` chunk arrives the SDK pushes an empty
            // assistant message (while status is still "submitted"), and that
            // message's own bubble renders the indicator instead — hence the
            // lastMessage check, or both would show at once.
            <div className="motion-message-in flex justify-start">
              <div className="bg-chat-ai max-w-[85%] rounded-md border px-4 py-2.5">
                <TypingIndicator />
              </div>
            </div>
          )}
          {error && !streaming && (
            // A failed turn leaves no assistant bubble to hang a retry off, and
            // the error toast is long gone by the time anyone reacts to it.
            <div className="flex items-center gap-2 self-start rounded-md border border-dashed px-3 py-2">
              <span className="text-muted-foreground text-xs">That reply didn&apos;t go through.</span>
              <button
                type="button"
                onClick={handleRegenerate}
                className="font-ui text-brand inline-flex items-center gap-1 text-xs font-medium hover:underline"
              >
                <RefreshCwIcon className="size-3" />
                Try again
              </button>
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      <div className="relative mx-auto w-full max-w-3xl shrink-0 p-2 md:p-4">
        {showJump && (
          <button
            type="button"
            onClick={jumpToLatest}
            aria-label={streaming ? "Jump to reply" : "Jump to latest"}
            className="motion-jump-in bg-card text-muted-foreground hover:text-foreground absolute right-16 bottom-4 z-10 flex items-center justify-center gap-1.5 rounded-full border p-2 shadow-sm md:-top-5 md:right-auto md:bottom-auto md:left-1/2 md:-translate-x-1/2 md:px-3 md:py-1.5 md:pointer-coarse:-top-8"
          >
            <ArrowDownIcon className="size-3.5" />
            <span className="font-ui hidden text-xs font-medium md:inline">
              {streaming ? "Jump to reply" : "Jump to latest"}
            </span>
          </button>
        )}
        <Composer
          onSend={handleSend}
          onStop={stop}
          disabled={streaming}
          streaming={streaming}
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
