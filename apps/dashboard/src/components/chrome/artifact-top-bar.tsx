import type { ComponentProps, ReactNode } from "react";

import { CommentTopbarControl } from "@/components/comments/comment-topbar-control.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { Logo } from "@/components/ui/logo.tsx";
import { Menu, MenuHead } from "@/components/ui/menu.tsx";

export type ArtifactTopBarProps = {
  title: string;
  titleId: string;
  menu?: { head: string; children: ReactNode };
  status?: ReactNode;
  actions?: ReactNode;
  actionsLabel: string;
  comments?: ComponentProps<typeof CommentTopbarControl>;
};

export function ArtifactTopBar({ title, titleId, menu, status, actions, actionsLabel, comments }: ArtifactTopBarProps) {
  return (
    <header className="artifact-topbar">
      <a className="artifact-topbar-back" href="/library" aria-label="Back to library">
        <Icon name="left" />
      </a>
      <span className="artifact-topbar-brand">
        <Logo withWordmark={false} aria-hidden="true" />
        <span>artiflow</span>
      </span>
      <div className="artifact-topbar-title">
        {menu === undefined ? (
          <h1>
            <span id={titleId} className="artifact-topbar-title-text">
              {title}
            </span>
          </h1>
        ) : (
          <h1>
            <Menu
              label="Document"
              width={260}
              trigger={
                <button type="button" className="artifact-topbar-doc">
                  <span id={titleId} className="artifact-topbar-title-text">
                    {title}
                  </span>
                  <Icon name="chev" />
                </button>
              }
            >
              <MenuHead>{menu.head}</MenuHead>
              {menu.children}
            </Menu>
          </h1>
        )}
      </div>
      {status === undefined ? null : <div className="artifact-topbar-status">{status}</div>}
      {actions === undefined && comments === undefined ? null : (
        <nav aria-label={actionsLabel} className="artifact-topbar-actions">
          {actions}
          {comments ? <CommentTopbarControl {...comments} /> : null}
        </nav>
      )}
    </header>
  );
}

export function TopBarStatus({ state, tone, children }: { state: string; tone?: "danger"; children: ReactNode }) {
  return (
    <span role="status" aria-live="polite" className="artifact-status" data-state={state} data-tone={tone}>
      <span className="artifact-status-dot" aria-hidden="true" />
      {children}
    </span>
  );
}
