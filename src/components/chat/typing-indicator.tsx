export function TypingIndicator() {
  return (
    <span className="text-muted-foreground inline-flex gap-1">
      <span className="motion-dot bg-muted-foreground size-1.5 rounded-full" />
      <span className="motion-dot bg-muted-foreground size-1.5 rounded-full" />
      <span className="motion-dot bg-muted-foreground size-1.5 rounded-full" />
    </span>
  );
}
