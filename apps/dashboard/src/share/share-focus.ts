import { useEffect, useRef, useState } from "react";

import type { PublicLinkRow, ShareGrant } from "../lib/auth-client.ts";
import type { shareRows } from "../query/shares.ts";

const NAMED_FOCUS = [
  "email",
  "copy-link",
  "create-link",
  "turn-off-link",
  "renew-link",
  "keep-it",
  "cancel-renew",
] as const;

type NamedFocus = (typeof NAMED_FOCUS)[number];

const isNamedFocus = (value: string): value is NamedFocus => (NAMED_FOCUS as readonly string[]).includes(value);

export function useFocusTargets() {
  const [focusAfter, setFocusAfter] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const copyLinkRef = useRef<HTMLButtonElement>(null);
  const createLinkRef = useRef<HTMLButtonElement>(null);
  const turnOffLinkRef = useRef<HTMLButtonElement>(null);
  const renewLinkRef = useRef<HTMLButtonElement>(null);
  const keepItRef = useRef<HTMLButtonElement>(null);
  const cancelRenewRef = useRef<HTMLButtonElement>(null);
  const roleSelects = useRef(new Map<string, HTMLButtonElement>());

  return {
    focusAfter,
    setFocusAfter,
    emailRef,
    copyLinkRef,
    createLinkRef,
    turnOffLinkRef,
    renewLinkRef,
    keepItRef,
    cancelRenewRef,
    roleSelects,
  };
}

export function useFocusReturn(
  {
    focusAfter,
    setFocusAfter,
    emailRef,
    copyLinkRef,
    createLinkRef,
    turnOffLinkRef,
    renewLinkRef,
    keepItRef,
    cancelRenewRef,
    roleSelects,
  }: ReturnType<typeof useFocusTargets>,
  {
    shares,
    links,
    publicOn,
    linkOptionsOpen,
    turnOffOpen,
    renewOpen,
  }: {
    shares: ReturnType<typeof shareRows<ShareGrant>>;
    links: ReturnType<typeof shareRows<PublicLinkRow>>;
    publicOn: boolean;
    linkOptionsOpen: boolean;
    turnOffOpen: boolean;
    renewOpen: boolean;
  },
): void {
  useEffect(() => {
    if (focusAfter === null) return;
    if (isNamedFocus(focusAfter)) {
      const target =
        focusAfter === "email"
          ? emailRef.current
          : focusAfter === "copy-link"
            ? copyLinkRef.current
            : focusAfter === "create-link"
              ? createLinkRef.current
              : focusAfter === "turn-off-link"
                ? turnOffLinkRef.current
                : focusAfter === "renew-link"
                  ? renewLinkRef.current
                  : focusAfter === "keep-it"
                    ? keepItRef.current
                    : cancelRenewRef.current;
      if (target === null) return;
      target.focus({ preventScroll: true });
      setFocusAfter(null);
      return;
    }
    if (shares.kind !== "ready") return;
    const target = roleSelects.current.get(focusAfter);
    if (target !== undefined) {
      target.focus({ preventScroll: true });
      setFocusAfter(null);
      return;
    }
    if (!shares.rows.some((row) => row.id === focusAfter)) {
      emailRef.current?.focus({ preventScroll: true });
      setFocusAfter(null);
    }
  }, [focusAfter, shares, links, publicOn, linkOptionsOpen, turnOffOpen, renewOpen]);
}
