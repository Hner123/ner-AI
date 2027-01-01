"use client";

import type { FileUIPart } from "ai";
import {
  ArrowUpIcon,
  FileTextIcon,
  GlobeIcon,
  ImageIcon,
  PaperclipIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { DocPart } from "@/lib/chat-message";
import { fileToFileUIPart } from "@/lib/messages";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 8MB
const MAX_DOC_BYTES = 500 * 1024 * 1024; // 500MB — matches /api/extract

const DOC_EXTENSIONS =
  ".pdf,.docx,.xlsx,.zip,.txt,.csv,.md,.markdown,.json,.yaml,.yml,.tsv,.log,.html,.htm,.xml,.ts,.tsx,.js,.jsx,.py,.sql,.sh,.css";

type ImageAttachment = { kind: "image"; file: File; previewUrl: string };
type DocAttachment = { kind: "doc"; filename: string; status: "reading" | "ready"; doc?: DocPart };
type Attachment = ImageAttachment | DocAttachment;

function formatChars(n: number) {
  return n >= 1000 ? `${Math.round(n / 1000)}k chars` : `${n} chars`;
}

function subscribePointer(notify: () => void) {
  const media = window.matchMedia("(pointer: coarse)");
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}

export function Composer({
  onSend,
  onStop,
  disabled,
  streaming,
  placeholder = "Message…",
  webSearch,
  onWebSearchChange,
  imageMode,
  onImageModeChange,
}: {
  onSend: (text: string, files: FileUIPart[], docs: DocPart[]) => void | boolean | Promise<void | boolean>;
  onStop?: () => void;
  disabled?: boolean;
  streaming?: boolean;
  placeholder?: string;
  /** Owned by the parent so the choice survives the empty-state → conversation
   *  hand-off, which remounts this component. */
  webSearch: boolean;
  onWebSearchChange: (on: boolean) => void;
  imageMode: boolean;
  onImageModeChange: (on: boolean) => void;
}) {
  const touch = useSyncExternalStore(
    subscribePointer,
    () => window.matchMedia("(pointer: coarse)").matches,
    () => false,
  );
  const textRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const previewUrls = useRef(new Set<string>());

  useEffect(() => {
    const urls = previewUrls.current;
    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  async function addDoc(file: File) {
    const placeholderItem: DocAttachment = {
      kind: "doc",
      filename: file.name,
      status: "reading",
    };
    setAttachments((prev) => [...prev, placeholderItem]);

    try {
      const body = new FormData();
      body.append("file", file);
      const res = await fetch("/api/extract", { method: "POST", body });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(typeof data?.error === "string" && data.error.trim() ? data.error : res.status === 401
          ? "Your session has expired. Please sign in again."
          : `Upload failed (${res.status}). Please try again.`);
        setAttachments((prev) => prev.filter((a) => a !== placeholderItem));
        return;
      }
      if (!data || typeof data.text !== "string") {
        throw new Error("The upload returned an invalid response. Please try again.");
      }
      setAttachments((prev) =>
        prev.map((a) => (a === placeholderItem ? { ...a, status: "ready", doc: data } : a)),
      );
      if (data.truncated) {
        toast.info(`${file.name} was long — only the first part was included.`);
      }
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : "Upload failed. Please try again.");
      setAttachments((prev) => prev.filter((a) => a !== placeholderItem));
    }
  }

  function addFiles(fileList: FileList | File[]) {
    if (sendingRef.current) return;
    for (const file of Array.from(fileList)) {
      if (file.type.startsWith("image/") && !file.name.toLowerCase().endsWith(".zip")) {
        if (file.size > MAX_IMAGE_BYTES) {
          toast.error(`${file.name} is over 8MB.`);
          continue;
        }
        const previewUrl = URL.createObjectURL(file);
        previewUrls.current.add(previewUrl);
        setAttachments((prev) => [
          ...prev,
          { kind: "image", file, previewUrl },
        ]);
      } else {
        if (file.size > MAX_DOC_BYTES) {
          toast.error(`${file.name} is over 500MB.`);
          continue;
        }
        void addDoc(file);
      }
    }
  }

  function removeAttachment(index: number) {
    if (sendingRef.current) return;
    const item = attachments[index];
    if (item?.kind === "image") {
      URL.revokeObjectURL(item.previewUrl);
      previewUrls.current.delete(item.previewUrl);
    }
    setAttachments((prev) => prev.filter((_, i) => i !== index));
  }

  async function submit() {
    const text = textRef.current?.value.trim() ?? "";
    if (disabled || sendingRef.current) return;

    if (attachments.some((a) => a.kind === "doc" && a.status === "reading")) {
      toast.info("Still reading a file — one moment.");
      return;
    }

    const images = attachments.filter((a): a is ImageAttachment => a.kind === "image");
    const docs = attachments
      .filter((a): a is DocAttachment => a.kind === "doc")
      .map((a) => a.doc)
      .filter((d): d is DocPart => Boolean(d));

    if (!text && images.length === 0 && docs.length === 0) return;

    sendingRef.current = true;
    setSending(true);
    try {
      const fileParts = await Promise.all(images.map((a) => fileToFileUIPart(a.file)));
      // New chats wait for creation; existing chats return as soon as sending starts.
      if (await onSend(text, fileParts, docs) === false) return;
      if (textRef.current) {
        textRef.current.value = "";
        textRef.current.style.height = "";
      }
      images.forEach((a) => {
        URL.revokeObjectURL(a.previewUrl);
        previewUrls.current.delete(a.previewUrl);
      });
      setAttachments([]);
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : "Could not send your message. Please try again.");
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void submit();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!touch && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  }

  function handlePaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    if (e.clipboardData.files.length) addFiles(e.clipboardData.files);
  }

  function handleDrop(e: DragEvent<HTMLFormElement>) {
    e.preventDefault();
    if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  }

  return (
    <form
      onSubmit={handleSubmit}
      onDrop={handleDrop}
      onDragOver={(e) => e.preventDefault()}
      className="surface-composer motion-composer-glow border-input bg-card focus-within:ring-ring/40 flex flex-col gap-2 rounded-md border p-2 shadow-sm focus-within:ring-2"
    >
      {attachments.length > 0 && (
        <div className="composer-attachments flex flex-wrap gap-2 px-1 pt-1">
          {attachments.map((a, i) =>
            a.kind === "image" ? (
              <div key={i} className="motion-chip-in group relative shrink-0">
                {/* eslint-disable-next-line @next/next/no-img-element -- ephemeral client-side blob: preview, not an optimizable asset */}
                <img
                  src={a.previewUrl}
                  alt={a.file.name}
                  className="border-border size-16 rounded-md border object-cover"
                />
                <button
                  type="button"
                  onClick={() => removeAttachment(i)}
                  disabled={sending}
                  aria-label={`Remove ${a.file.name}`}
                  className="touch-action bg-foreground text-background absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:top-0 pointer-coarse:right-0"
                >
                  <XIcon className="size-3" />
                </button>
              </div>
            ) : (
              <div
                key={i}
                className="motion-chip-in group border-border bg-muted/50 relative flex max-w-full items-center gap-2 rounded-lg border px-2.5 py-2 pointer-coarse:pr-12"
              >
                <FileTextIcon className="text-muted-foreground size-4 shrink-0" />
                <div className="min-w-0 font-ui">
                  <div className="max-w-40 truncate text-xs font-medium">{a.filename}</div>
                  <div className="text-muted-foreground text-[11px] tabular-nums">
                    {a.status === "reading" ? "Reading…" : a.doc ? formatChars(a.doc.chars) : ""}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => removeAttachment(i)}
                  disabled={sending}
                  aria-label={`Remove ${a.filename}`}
                  className="touch-action bg-foreground text-background absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:top-0 pointer-coarse:right-0"
                >
                  <XIcon className="size-3" />
                </button>
              </div>
            ),
          )}
        </div>
      )}

      <div className="flex flex-wrap items-end gap-2 md:flex-nowrap">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="rounded-xl"
          onClick={() => fileInputRef.current?.click()}
          disabled={sending}
          aria-label="Attach image or document"
        >
          <PaperclipIcon className="size-4" />
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept={`image/*,${DOC_EXTENSIONS}`}
          multiple
          disabled={sending}
          className="hidden"
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => onImageModeChange(!imageMode)}
          aria-pressed={imageMode}
          aria-label="Make an image"
          title="Images only — no spreadsheets or documents while this is on. It can draw with this off too."
          className={
            imageMode
              ? "bg-brand/12 text-brand hover:bg-brand/20 hover:text-brand w-auto gap-1.5 rounded-xl px-2.5"
              : "rounded-xl"
          }
        >
          <ImageIcon className="size-4" />
          {imageMode && <span className="font-ui hidden text-xs md:inline">Image</span>}
        </Button>
        <Button
          type="button"
          variant="ghost"
          // Always the icon size, so the button keeps its height (size-8) when
          // the label appears — switching to size="sm" made it 4px shorter and
          // knocked the whole composer row out of alignment. Only the width
          // grows.
          size="icon"
          onClick={() => onWebSearchChange(!webSearch)}
          aria-pressed={webSearch}
          aria-label="Search the web"
          title="Search the web — slower, and uses far more tokens"
          className={
            webSearch
              ? "bg-brand/12 text-brand hover:bg-brand/20 hover:text-brand w-auto gap-1.5 rounded-xl px-2.5"
              : "rounded-xl"
          }
        >
          <GlobeIcon className="size-4" />
          {webSearch && <span className="font-ui hidden text-xs md:inline">Search</span>}
        </Button>
        <Textarea
          ref={textRef}
          aria-label="Message"
          enterKeyHint={touch ? "enter" : "send"}
          onInput={(e) => {
            if (CSS.supports("field-sizing", "content")) return;
            const field = e.currentTarget;
            field.style.height = "auto";
            field.style.height = `${field.scrollHeight}px`;
          }}
          rows={1}
          placeholder={placeholder}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          readOnly={sending}
          className="placeholder:font-ui order-first max-h-[min(12rem,22dvh)] min-h-10 min-w-0 basis-full resize-none overflow-y-auto md:order-none md:max-h-48 md:flex-1 border-0 bg-transparent px-2 py-1.5 shadow-none focus-visible:ring-0"
        />
        {streaming ? (
          <Button type="button" size="icon" variant="secondary" onClick={onStop} aria-label="Stop" className="motion-press ml-auto rounded-sm md:ml-0">
            <SquareIcon className="size-3.5" />
          </Button>
        ) : (
          <Button
            type="submit"
            aria-label="Send"
            size="icon"
            disabled={disabled || sending}
            className="surface-send motion-press ml-auto md:ml-0 bg-brand text-brand-foreground hover:bg-brand/85 rounded-sm"
          >
            <ArrowUpIcon className="size-4" />
          </Button>
        )}
      </div>
    </form>
  );
}
