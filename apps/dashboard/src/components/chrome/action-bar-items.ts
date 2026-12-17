import type { ControlState } from "@artiflow/domain/artifact-controls";

export type BarItem<T> =
  | { readonly type: "action"; readonly id: string; readonly control: ControlState; readonly value: T }
  | { readonly type: "text"; readonly id: string; readonly text: string }
  | { readonly type: "separator"; readonly id: string; readonly className?: string };

const dropLooseSeparators = <T>(items: readonly BarItem<T>[]): readonly BarItem<T>[] => {
  const kept = items.filter((item, index) => {
    if (item.type !== "separator") return true;
    if (index === 0 || index === items.length - 1) return false;
    return items[index + 1]?.type !== "separator";
  });
  return kept.length === items.length ? kept : dropLooseSeparators(kept);
};

export function visibleBarItems<T>(items: readonly BarItem<T>[]): readonly BarItem<T>[] {
  const present = items.filter((item) => item.type !== "action" || item.control.kind !== "absent");
  if (!present.some((item) => item.type === "action")) return [];
  return dropLooseSeparators(present);
}
