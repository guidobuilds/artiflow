import type { Ref } from "react";
import type { ControlState } from "@artiflow/domain/artifact-controls";

import { ActionBar } from "@/components/chrome/action-bar.tsx";

import { PROPERTIES_LABEL, PROPERTIES_PANEL_ID } from "../properties-target.ts";

export function PropertiesToggle({
  control,
  pressed,
  onToggle,
  buttonRef,
}: {
  control: ControlState;
  pressed: boolean;
  onToggle: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <ActionBar
      label={PROPERTIES_LABEL}
      placement="corner"
      items={[
        {
          type: "action",
          id: "properties",
          control,
          value: {
            label: PROPERTIES_LABEL,
            icon: "sliders",
            shortcut: "I",
            pressed,
            "aria-controls": PROPERTIES_PANEL_ID,
            onClick: onToggle,
            ref: buttonRef,
          },
        },
      ]}
    />
  );
}
