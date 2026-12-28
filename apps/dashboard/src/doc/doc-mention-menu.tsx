import type { CSSProperties } from "react";

import { Icon } from "@/components/ui/icon.tsx";

export type DocMentionMenuProps = {
  people: readonly { id: string; name: string }[];
  activeIndex: number;
  top: number;
  left: number;
  query: string;
  onSelect: (person: { id: string; name: string }) => void;
  onHover: (index: number) => void;
};

export function DocMentionMenu({ people, activeIndex, top, left, query, onSelect, onHover }: DocMentionMenuProps) {
  return (
    <div
      data-doc-mention-menu=""
      role="menu"
      aria-label="Mention people"
      className="doc-slash-menu"
      style={{ top, left } as CSSProperties}
    >
      <p className="doc-slash-title">Mention {query === "" ? "someone" : `“${query}”`}</p>
      {people.length === 0 ? (
        <p className="doc-slash-empty" role="status">
          No people match
        </p>
      ) : (
        people.map((person, index) => (
          <button
            key={person.id}
            type="button"
            role="menuitem"
            aria-selected={index === activeIndex}
            className={`doc-slash-item ${index === activeIndex ? "is-active" : ""}`}
            onMouseEnter={() => onHover(index)}
            onClick={() => onSelect(person)}
          >
            <Icon name="at" className="size-4" />
            <span>{person.name}</span>
          </button>
        ))
      )}
    </div>
  );
}
