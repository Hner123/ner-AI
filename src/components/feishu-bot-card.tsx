"use client";

import { format, formatDistanceToNow, parseISO } from "date-fns";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { MAX_INSTRUCTIONS_CHARS, MAX_MEMORIES, MAX_MEMORY_CHARS } from "@/lib/feishu-worker/memory";

type Bot = {
  appId: string;
  createdAt: string;
  lastConnectedAt: string | null;
  lastError: boolean;
  instructions: string | null;
};
type Mode = "idle" | "starting" | "pending" | "cancelling" | "removing" | "refreshing";
const setupSchema = z.object({
  status: z.literal("pending"),
  qr: z.string().startsWith("data:image/png;base64,"),
  expiresAt: z.iso.datetime(),
  pollEverySec: z.number().finite().min(3).max(30),
});
const statusSchema = z.object({
  status: z.enum(["none", "created", "pending", "expired", "denied", "unsupported", "failed"]),
});
const messages = {
  none: "Bot setup was cancelled. You can create a new QR code.",
  expired: "The QR code expired. Please create a new one.",
  denied: "Bot creation was declined. Please try again.",
  unsupported: "Only Feishu is supported. Please scan with the Feishu app, not Lark.",
  failed: "Couldn't create your Feishu bot. Please try again.",
};

export function FeishuBotCard({ bot, hasPendingSetup }: { bot: Bot | null; hasPendingSetup: boolean }) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>(!bot && hasPendingSetup ? "starting" : "idle");
  const [setup, setSetup] = useState<z.infer<typeof setupSchema> | null>(null);

  useEffect(() => {
    if (mode === "idle" || mode === "refreshing") return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    const controller = new AbortController();
    const request = (url: string, method: string) => fetch(url, {
      method, signal: controller.signal, cache: "no-store",
    });

    function created() {
      setSetup(null);
      setMode("refreshing");
      toast.success("Feishu bot created.");
      router.refresh();
    }

    async function change() {
      try {
        if (mode === "starting") {
          const response = await request("/api/feishu/bot/setup", "POST");
          if (!active) return;
          if (response.status === 409) {
            setMode("refreshing");
            router.refresh();
            return;
          }
          if (!response.ok) throw new Error();
          const pending = setupSchema.parse(await response.json());
          if (!active) return;
          setSetup(pending);
          setMode("pending");
        } else {
          const removing = mode === "removing";
          const response = await request(removing ? "/api/feishu/bot" : "/api/feishu/bot/setup", "DELETE");
          if (!active) return;
          if (!response.ok) throw new Error();
          setSetup(null);
          setMode(removing ? "refreshing" : "idle");
          toast.success(removing ? "Feishu bot removed." : "Bot setup cancelled.");
          router.refresh();
        }
      } catch {
        if (!active) return;
        toast.error(mode === "starting" ? messages.failed : "Couldn't save the change. Please try again.");
        setMode(mode === "cancelling" && setup ? "pending" : "idle");
      }
    }

    function schedule() {
      clearTimeout(timer);
      if (active && document.visibilityState === "visible" && setup) {
        timer = setTimeout(() => void poll(), Math.max(3, setup.pollEverySec) * 1000);
      }
    }

    async function poll() {
      if (!active || inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      let again = true;
      try {
        const response = await request("/api/feishu/bot/setup", "GET");
        if (!active) return;
        const parsed = statusSchema.safeParse(await response.json());
        const status = parsed.success ? parsed.data.status : "failed";
        if (!active) return;
        if (status === "created") {
          again = false;
          created();
        } else if (status !== "pending") {
          again = false;
          setSetup(null);
          setMode("idle");
          toast.error(messages[status]);
        }
      } catch {
        if (!active) return;
        // A failed HTTP request cannot confirm the outcome; retry until expiry.
        if (setup && Date.now() >= Date.parse(setup.expiresAt)) {
          again = false;
          setSetup(null);
          setMode("idle");
          toast.error(messages.expired);
        }
      } finally {
        inFlight = false;
        if (again) schedule();
      }
    }

    if (mode === "pending") {
      schedule();
      document.addEventListener("visibilitychange", schedule);
    } else {
      void change();
    }
    return () => {
      active = false;
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [mode, router, setup]);

  function remove() {
    if (mode !== "idle") return;
    if (window.confirm("Remove your Feishu bot from this app? This disconnects it here. You must delete the bot in Feishu separately.")) setMode("removing");
  }

  return (
    <section className="space-y-4" aria-labelledby="feishu-bot-heading">
      <div>
        <h2 id="feishu-bot-heading" className="font-ui text-sm font-medium tracking-wide uppercase">Feishu bot</h2>
        <p className="text-muted-foreground mt-1 text-sm">Create your own Feishu bot and chat with Chatbot from Feishu.</p>
      </div>
      <div className="space-y-3 rounded-md border p-4" aria-live="polite">
        {bot ? (
          <>
            <p className="font-ui text-sm font-medium">Connected</p>
            <p className="font-data text-xs break-all">App ID: {bot.appId}</p>
            <p className="text-muted-foreground font-data text-xs">
              Created <time dateTime={bot.createdAt}>{format(parseISO(bot.createdAt.slice(0, 10)), "MMM d, yyyy")}</time> (UTC)
            </p>
            <p className="text-muted-foreground text-sm">
              {bot.lastConnectedAt ? `Last connected ${formatDistanceToNow(parseISO(bot.lastConnectedAt), { addSuffix: true })}` : "Waiting for the bot service to connect"}
            </p>
            {bot.lastError && <p className="text-destructive text-sm">The bot service reported a problem</p>}
            <BotPreferences instructions={bot.instructions} />
            <Button variant="outline" className="text-destructive hover:text-destructive" disabled={mode !== "idle"} onClick={remove}>
              {mode === "removing" ? "Removing..." : "Remove bot"}
            </Button>
          </>
        ) : setup ? (
          <>
            <div className="w-fit max-w-full rounded-md bg-white p-3">
              <img src={setup.qr} alt="QR code to create your Feishu bot" width={320} height={320} className="aspect-square h-auto max-w-full" />
            </div>
            <ol className="list-inside list-decimal space-y-1 text-sm">
              <li>Scan with the Feishu app</li>
              <li>Name your bot and confirm</li>
              <li>Wait here; this page updates by itself</li>
            </ol>
            <p className="text-muted-foreground font-data text-xs">
              Expires <time dateTime={setup.expiresAt}>{format(parseISO(setup.expiresAt), "MMM d, HH:mm:ss")}</time>
            </p>
            <Button variant="outline" disabled={mode !== "pending"} onClick={() => setMode("cancelling")}>
              {mode === "cancelling" ? "Cancelling..." : "Cancel"}
            </Button>
          </>
        ) : (
          <Button disabled={mode !== "idle"} onClick={() => setMode("starting")}>
            {mode === "starting" ? "Creating QR code..." : mode === "refreshing" ? "Updating..." : "Create my Feishu bot"}
          </Button>
        )}
      </div>
    </section>
  );
}

const memoriesSchema = z.object({
  memories: z.array(z.object({
    id: z.string(), content: z.string().max(MAX_MEMORY_CHARS), createdAt: z.iso.datetime(),
  })).max(MAX_MEMORIES),
});
type Memory = z.infer<typeof memoriesSchema>["memories"][number];

async function fetchMemories(signal: AbortSignal) {
  const response = await fetch("/api/feishu/bot/memory", { signal, cache: "no-store" });
  if (!response.ok) throw new Error();
  return memoriesSchema.parse(await response.json()).memories;
}

function BotPreferences({ instructions }: { instructions: string | null }) {
  const [draft, setDraft] = useState(instructions ?? "");
  const [saved, setSaved] = useState(instructions ?? "");
  const [saving, setSaving] = useState(false);
  const [memories, setMemories] = useState<Memory[]>([]);
  const [loading, setLoading] = useState(true);
  const [memoryError, setMemoryError] = useState(false);
  const [removing, setRemoving] = useState(false);
  const lifetime = useRef<AbortController | null>(null);

  const loadMemories = useCallback((signal: AbortSignal) => {
    return fetchMemories(signal).then((memories) => {
      if (signal.aborted) return;
      setMemories(memories);
      setMemoryError(false);
    }).catch(() => {
      if (!signal.aborted) setMemoryError(true);
    }).finally(() => {
      if (!signal.aborted) setLoading(false);
    });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void loadMemories(controller.signal);
    return () => { controller.abort(); };
  }, [loadMemories]);

  async function saveInstructions() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || saving) return;
    const instructions = draft.trim();
    setSaving(true);
    try {
      const response = await fetch("/api/feishu/bot", {
        method: "PATCH", signal, cache: "no-store",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ instructions }),
      });
      if (!response.ok) throw new Error();
      if (signal.aborted) return;
      setSaved(instructions);
      setDraft(instructions);
      toast.success("Instructions saved.");
    } catch {
      if (!signal.aborted) toast.error("Couldn't save instructions. Please try again.");
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  function refreshMemories() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || loading || removing) return;
    setLoading(true);
    void loadMemories(signal);
  }

  async function removeMemory(id?: string) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || removing || loading) return;
    if (!id && !window.confirm("Clear all your bot's saved memories?")) return;
    setRemoving(true);
    try {
      const response = await fetch(`/api/feishu/bot/memory${id ? `/${encodeURIComponent(id)}` : ""}`, {
        method: "DELETE", signal, cache: "no-store",
      });
      if (!response.ok) throw new Error();
      if (signal.aborted) return;
      toast.success(id ? "Memory removed." : "Memories cleared.");
      setLoading(true);
      await loadMemories(signal);
    } catch {
      if (!signal.aborted) toast.error("Couldn't remove memories. Please try again.");
    } finally {
      if (!signal.aborted) setRemoving(false);
    }
  }

  return (
    <div className="space-y-5 border-y py-4">
      <div className="space-y-2">
        <label htmlFor="feishu-bot-instructions" className="font-ui text-sm font-medium">Instructions</label>
        <Textarea
          id="feishu-bot-instructions" value={draft} maxLength={MAX_INSTRUCTIONS_CHARS}
          disabled={saving} onChange={(event) => setDraft(event.target.value)}
          aria-describedby="feishu-instructions-help feishu-instructions-count"
          placeholder="Example: You are my sales assistant. Answer in Tagalog and keep replies short."
        />
        <p id="feishu-instructions-help" className="text-muted-foreground text-xs">Applies to your next message. Only you can see this.</p>
        <div className="flex items-center justify-between gap-2">
          <span id="feishu-instructions-count" className="text-muted-foreground font-data text-xs">{draft.length} of {MAX_INSTRUCTIONS_CHARS} characters</span>
          <Button size="sm" disabled={saving || draft.trim() === saved || draft.length > MAX_INSTRUCTIONS_CHARS} onClick={() => void saveInstructions()}>
            {saving ? "Saving..." : "Save"}
          </Button>
        </div>
      </div>
      <section className="space-y-2" aria-labelledby="feishu-memory-heading" aria-busy={loading || removing}>
        <div className="flex items-center justify-between gap-2">
          <h3 id="feishu-memory-heading" className="font-ui text-sm font-medium">Memory</h3>
          {!loading && !memoryError && <span className="text-muted-foreground font-data text-xs">{memories.length} of {MAX_MEMORIES}</span>}
        </div>
        <p className="text-muted-foreground text-xs">Your bot saves short facts to remember across conversations.</p>
        {loading ? <p className="text-muted-foreground text-sm">Loading memories...</p> : memoryError ? (
          <p role="alert" className="text-destructive text-sm">Couldn&apos;t load memories. Try refreshing.</p>
        ) : memories.length ? (
          <ul className="divide-y">
            {memories.map((memory) => (
              <li key={memory.id} className="flex items-start justify-between gap-3 py-2">
                <div className="min-w-0 space-y-1">
                  <p className="text-sm break-words">{memory.content}</p>
                  <p className="text-muted-foreground font-data text-xs">
                    <time dateTime={memory.createdAt}>{format(parseISO(memory.createdAt.slice(0, 10)), "MMM d, yyyy")}</time> (UTC)
                  </p>
                </div>
                <Button size="sm" variant="ghost" aria-label="Remove memory" disabled={removing} onClick={() => void removeMemory(memory.id)}>Remove</Button>
              </li>
            ))}
          </ul>
        ) : <p className="text-muted-foreground text-sm">Nothing saved yet. Tell your bot to remember something.</p>}
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={loading || removing} onClick={refreshMemories}>Refresh</Button>
          <Button size="sm" variant="outline" disabled={loading || removing || memoryError || !memories.length} onClick={() => void removeMemory()}>Clear all</Button>
        </div>
      </section>
    </div>
  );
}
