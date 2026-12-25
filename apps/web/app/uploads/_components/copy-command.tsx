"use client";

import { useRef, useState } from "react";

/** A command to paste into PowerShell, with a button that copies it. */
export function CopyCommand({ command, label }: { command: string; label: string }) {
  const text = useRef<HTMLElement>(null);
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Not allowed here: mark it, so that Ctrl+C does it.
      if (text.current) window.getSelection()?.selectAllChildren(text.current);
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-md border border-line bg-surface-2 p-2 sm:flex-row sm:items-start">
      <code ref={text} aria-label={label} className="min-w-0 flex-1 px-1 py-0.5 font-mono text-xs leading-relaxed [overflow-wrap:anywhere]">
        {command}
      </code>
      <button type="button" onClick={() => void copy()} className="shrink-0 self-start rounded-md border border-line bg-surface px-2.5 py-1 text-sm text-fg hover:bg-surface-2">
        <span role="status">{copied ? "Copied" : "Copy"}</span>
      </button>
    </div>
  );
}
