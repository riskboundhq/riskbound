"use client";

import { useState } from "react";

/** Copies the code block it sits in. */
export default function CopyButton() {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="copy"
      aria-label={copied ? "Copied" : "Copy code"}
      onClick={async (e) => {
        const pre = e.currentTarget.closest(".code-block")?.querySelector("pre");
        if (!pre) return;
        try {
          await navigator.clipboard.writeText(pre.innerText.replace(/\n$/, ""));
          setCopied(true);
          setTimeout(() => setCopied(false), 1600);
        } catch {
          // Clipboard refused (an insecure origin, or no permission). The text is still selectable.
        }
      }}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}
