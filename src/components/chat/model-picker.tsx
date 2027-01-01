"use client";

import { BrainIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ReasoningLevel } from "@/lib/gateway";
import { formatModelLabel } from "@/lib/model-labels";

const levels = [
  { value: "auto", label: "Auto", hint: "The model's own default" },
  { value: "low", label: "Low", hint: "Quickest" },
  { value: "medium", label: "Medium", hint: "Balanced" },
  { value: "high", label: "High", hint: "Slower, for hard questions" },
] as const;

const storageKey = "nerkyot-reasoning";
let inMemory: ReasoningLevel | undefined;

function readLevel(): ReasoningLevel {
  if (inMemory) return inMemory;
  try {
    const saved = localStorage.getItem(storageKey);
    return levels.find((level) => level.value === saved)?.value ?? "auto";
  } catch {
    return "auto";
  }
}

function subscribe(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener(storageKey, notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(storageKey, notify);
  };
}

function setLevel(value: ReasoningLevel) {
  try {
    localStorage.setItem(storageKey, value);
    inMemory = undefined;
  } catch {
    inMemory = value;
  }
  window.dispatchEvent(new Event(storageKey));
}

export function useReasoningLevel() {
  return useSyncExternalStore(subscribe, readLevel, (): ReasoningLevel => "auto");
}

type PickerProps = {
  models: string[];
  value: string;
  onChange: (model: string) => void;
  level: ReasoningLevel;
  disabled?: boolean;
};

export function ModelPicker({ models, value, onChange, level, disabled }: PickerProps) {
  return (
    <>
      <Select value={value} onValueChange={(next) => next && onChange(next)} disabled={disabled}>
        <SelectTrigger aria-label="Model" className="w-44 min-w-0 font-ui text-xs sm:w-56" size="sm">
          <SelectValue className="min-w-0">
            <span className="truncate">{formatModelLabel(value)}</span>
          </SelectValue>
        </SelectTrigger>
        <SelectContent className="w-56 max-w-[calc(100dvw-2rem)]" alignItemWithTrigger={false}>
          {models.map((m) => (
            <SelectItem key={m} value={m} className="font-data text-xs">
              {formatModelLabel(m)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select value={level} onValueChange={(next) => next && setLevel(next)} disabled={disabled}>
        <SelectTrigger aria-label="Reasoning level" className="shrink-0 font-ui text-xs" size="sm">
          <SelectValue>
            <BrainIcon aria-hidden />
            {levels.find((item) => item.value === level)?.label}
          </SelectValue>
        </SelectTrigger>
        <SelectContent className="w-64 max-w-[calc(100dvw-2rem)]" alignItemWithTrigger={false}>
          {levels.map(({ value, label, hint }) => (
            <SelectItem key={value} value={value} className="font-ui">
              <span className="flex flex-col">
                {label}
                <span className="text-muted-foreground text-xs">{hint}</span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </>
  );
}

export function ChatPickers(props: PickerProps) {
  return (
    <>
      <div className="hidden shrink-0 gap-2 sm:flex">
        <ModelPicker {...props} />
      </div>
      <Dialog>
        <DialogTrigger
          render={
            <Button
              variant="outline"
              size="sm"
              disabled={props.disabled}
              className="font-ui gap-1 text-xs sm:hidden"
              aria-label="Model and reasoning level"
            >
              <span className="max-w-[24vw] truncate">{formatModelLabel(props.value)}</span>
              <BrainIcon aria-hidden />
              <span className="capitalize">{props.level}</span>
            </Button>
          }
        />
        <DialogContent className="[&_[data-slot=select-trigger]]:w-full">
          <DialogTitle className="pr-10">Model and reasoning</DialogTitle>
          <ModelPicker {...props} />
        </DialogContent>
      </Dialog>
    </>
  );
}
