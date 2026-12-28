import { useRef, useState } from "react";

import {
  createManualArtifact,
  importDocumentFile,
  type ImportedArtifactOutcome,
  type ManualArtifactKind,
  type ManualArtifactOutcome,
} from "../lib/artifact-api.ts";
import { ownArtifactOpenHref } from "../lib/library-access.ts";
import { Button, type ButtonProps } from "@/components/ui/button.tsx";
import { Menu, MenuItem } from "@/components/ui/menu.tsx";
import { Icon, type IconName } from "@/components/ui/icon.tsx";
import { useToast } from "@/components/ui/toast.tsx";

const ITEMS: readonly { kind: ManualArtifactKind; label: string; icon: IconName }[] = [
  { kind: "doc", label: "New document", icon: "doc" },
  { kind: "canvas", label: "New design", icon: "artboard" },
];

export function NewArtifactMenu({
  onCreated,
  variant = "primary",
  size,
}: {
  onCreated?: (artifact: ManualArtifactOutcome | ImportedArtifactOutcome) => void;
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
}) {
  const { toast } = useToast();
  const inFlight = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<ManualArtifactKind | "import" | null>(null);
  const busy = pending !== null;

  const create = (kind: ManualArtifactKind) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(kind);
    void createManualArtifact(kind).then((result) => {
      if (!result.ok) {
        inFlight.current = false;
        setPending(null);
        toast(result.error);
        return;
      }
      onCreated?.(result.value);
      window.location.assign(ownArtifactOpenHref(result.value.kind, result.value.artifactId));
    });
  };

  const importFile = (file: File) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending("import");
    void importDocumentFile(file).then((result) => {
      if (!result.ok) {
        inFlight.current = false;
        setPending(null);
        toast(result.error);
        return;
      }
      onCreated?.(result.value);
      window.location.assign(ownArtifactOpenHref(result.value.kind, result.value.artifactId));
    });
  };

  return (
    <>
      <input
        ref={fileRef}
        type="file"
        accept=".md,.markdown,.txt,.html,.htm,.csv"
        aria-label="Import document file"
        className="sr-only"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file !== undefined) importFile(file);
        }}
      />
      <Menu
        label="New artifact"
        trigger={
          <Button
            variant={variant}
            size={size}
            disabled={busy}
            aria-busy={busy}
            aria-label={busy ? "Creating an artifact" : "New artifact"}
          >
            <Icon name="plus" className="size-[14px]" />
            {busy ? "Creating…" : "New"}
          </Button>
        }
      >
        {ITEMS.map((item) => (
          <MenuItem
            key={item.kind}
            icon={item.icon}
            disabled={busy}
            onClick={() => create(item.kind)}
            aria-busy={pending === item.kind}
          >
            {pending === item.kind ? "Creating…" : item.label}
          </MenuItem>
        ))}
        <MenuItem icon="doc" disabled={busy} onClick={() => fileRef.current?.click()} aria-busy={pending === "import"}>
          {pending === "import" ? "Importing…" : "Import document"}
        </MenuItem>
      </Menu>
    </>
  );
}

export default NewArtifactMenu;
