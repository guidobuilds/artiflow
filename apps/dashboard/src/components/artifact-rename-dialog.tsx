import { useState, type FormEvent } from "react";

import { Button, ButtonGroup } from "@/components/ui/button.tsx";
import {
  Dialog,
  DialogContent,
  DialogFoot,
  DialogHead,
  DialogSection,
  DialogTitle,
} from "@/components/ui/dialog.tsx";
import { Field, Input } from "@/components/ui/input.tsx";
import { renameArtifact, renameNotice, renameState } from "@/artifact-api.ts";

/**
 * Rename dialog shared by the HTML viewer, the document editor and the design
 * canvas. It only patches artifact metadata: the document H1 and the canvas
 * scene are never touched.
 */
export function ArtifactRenameDialog({
  id,
  title,
  onClose,
  onSaved,
}: {
  id: string;
  title: string;
  onClose: () => void;
  onSaved: (title: string) => void;
}) {
  const [value, setValue] = useState(title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = renameState(title, value);
  const notice = renameNotice(state);
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (state !== "ready" || busy) return;
    setBusy(true);
    setError(null);
    void renameArtifact(id, value.trim()).then((result) => {
      setBusy(false);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onSaved(result.value.title);
    });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent size="sm" aria-describedby={undefined}>
        <DialogHead />
        <DialogTitle>Rename artifact</DialogTitle>
        <form onSubmit={save}>
          <DialogSection className="border-t-0">
            <Field label="Title" htmlFor="artifact-rename" error={error ?? notice ?? undefined}>
              <Input id="artifact-rename" value={value} autoFocus onChange={(event) => setValue(event.target.value)} />
            </Field>
          </DialogSection>
          <DialogFoot className="justify-end">
            <ButtonGroup>
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={state !== "ready" || busy}>
                {busy ? "Saving…" : "Save"}
              </Button>
            </ButtonGroup>
          </DialogFoot>
        </form>
      </DialogContent>
    </Dialog>
  );
}
