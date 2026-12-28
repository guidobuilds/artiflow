import { createElement, useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Icon } from "../components/ui/icon.tsx";
import { Select } from "../components/ui/select.tsx";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../components/ui/tooltip.tsx";
import { docCodeLanguageChoices } from "./doc-code-language.ts";

type CopyStatusTone = "none" | "ok" | "bad";

type CopyStatus = { message: string; tone: CopyStatusTone };

const EMPTY_STATUS: CopyStatus = { message: "", tone: "none" };

export type CodeBlockToolbarProps = {
  language: string | null;
  editable: boolean;
  wrap: boolean;
  lineNumbers: boolean;
  onLanguageChange: (language: string | null) => void;
  onToggleWrap: () => void;
  onToggleLineNumbers: () => void;
  onCopy: () => Promise<boolean>;
};

export function CodeBlockToolbar({
  language,
  editable,
  wrap,
  lineNumbers,
  onLanguageChange,
  onToggleWrap,
  onToggleLineNumbers,
  onCopy,
}: CodeBlockToolbarProps) {
  const [status, setStatus] = useState<CopyStatus>(EMPTY_STATUS);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const clearTimer = useRef<number | null>(null);
  const announceTimer = useRef<number | null>(null);
  const attempt = useRef(0);
  const tooltipSuppressed = useRef(false);
  const statusActive = useRef(false);

  const clearTimers = useCallback(() => {
    if (clearTimer.current !== null) {
      window.clearTimeout(clearTimer.current);
      clearTimer.current = null;
    }
    if (announceTimer.current !== null) {
      window.clearTimeout(announceTimer.current);
      announceTimer.current = null;
    }
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const announce = useCallback(
    (message: "Copied code." | "Copy failed.", tone: "ok" | "bad") => {
      clearTimers();
      const id = attempt.current + 1;
      attempt.current = id;
      statusActive.current = true;
      flushSync(() => setStatus({ message: "", tone }));
      announceTimer.current = window.setTimeout(() => {
        announceTimer.current = null;
        if (attempt.current !== id) return;
        setStatus({ message, tone });
      }, 0);
      clearTimer.current = window.setTimeout(() => {
        clearTimer.current = null;
        if (attempt.current !== id) return;
        statusActive.current = false;
        tooltipSuppressed.current = false;
        setStatus(EMPTY_STATUS);
      }, 3000);
    },
    [clearTimers],
  );

  const handleTooltipOpenChange = useCallback((next: boolean) => {
    if (next) {
      if (tooltipSuppressed.current || statusActive.current) return;
      setTooltipOpen(true);
      return;
    }
    setTooltipOpen(false);
  }, []);

  const copy = useCallback(() => {
    tooltipSuppressed.current = true;
    setTooltipOpen(false);
    void onCopy().then(
      (copied) => announce(copied ? "Copied code." : "Copy failed.", copied ? "ok" : "bad"),
      () => announce("Copy failed.", "bad"),
    );
  }, [announce, onCopy]);

  const copied = status.tone === "ok";
  const statusClass =
    status.tone === "ok" ? " doc-code-status-ok" : status.tone === "bad" ? " doc-code-status-bad" : "";

  return createElement(
    TooltipProvider,
    null,
    createElement(Select, {
      label: "Code language",
      className: "doc-code-language",
      value: language ?? "",
      options: docCodeLanguageChoices(language),
      onChange: (value: string) => onLanguageChange(value === "" ? null : value),
      disabled: !editable,
      sheetModal: false,
    }),
    createElement(
      "button",
      {
        type: "button",
        className: "doc-code-control doc-code-wrap",
        "aria-label": "Toggle line wrap",
        "aria-pressed": wrap,
        disabled: !editable,
        onClick: onToggleWrap,
      },
      "Wrap",
    ),
    createElement(
      "button",
      {
        type: "button",
        className: "doc-code-control doc-code-lines",
        "aria-label": "Toggle line numbers",
        "aria-pressed": lineNumbers,
        disabled: !editable,
        onClick: onToggleLineNumbers,
      },
      "#",
    ),
    createElement(
      "span",
      {
        className: `doc-code-status${statusClass}`,
        role: "status",
        "aria-live": "polite",
      },
      status.message,
    ),
    createElement(
      Tooltip,
      { disableHoverableContent: true, open: tooltipOpen, onOpenChange: handleTooltipOpenChange },
      createElement(TooltipTrigger, {
        asChild: true,
        children: createElement(
          "button",
          {
            type: "button",
            className: "doc-code-copy",
            "aria-label": "Copy code",
            "data-copied": copied ? "true" : "false",
            onClick: copy,
          },
          createElement(Icon, { name: copied ? "check" : "copy" }),
        ),
      }),
      createElement(TooltipContent, null, "Copy code"),
    ),
  );
}
