"use client";

import { useRef, type ComponentPropsWithoutRef } from "react";

import { CopyButton } from "@/components/chat/copy-button";
import { cn } from "@/lib/utils";

/**
 * A <pre> from the markdown renderer with its own copy button. The text is
 * read off the DOM node at click time, so it copies exactly what's on screen —
 * without the syntax highlighter's markup, and without re-deriving it from the
 * message source.
 */
export function CodeBlock({ children, className, ...props }: ComponentPropsWithoutRef<"pre">) {
  const ref = useRef<HTMLPreElement>(null);

  return (
    <div className="group/code flex items-start rounded-md bg-(--tw-prose-pre-bg)">
      <pre ref={ref} className={cn("min-w-0 flex-1 overflow-x-auto", className)} {...props}>
        {children}
      </pre>
      <CopyButton
        getText={() => ref.current?.innerText ?? ""}
        label="Copy code"
        className="touch-action pointer-events-none m-1 shrink-0 bg-transparent text-(color:--tw-prose-pre-code) opacity-0 transition-opacity group-hover/code:pointer-events-auto group-hover/code:opacity-100 hover:bg-current/10 hover:text-(color:--tw-prose-pre-code) focus-visible:pointer-events-auto focus-visible:bg-current/10 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-current"
      />
    </div>
  );
}
