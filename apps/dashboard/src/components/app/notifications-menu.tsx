import { useCallback, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";

import { DISMISS_LEVEL } from "@/components/ui/dismiss-stack.ts";
import { Icon } from "@/components/ui/icon.tsx";
import { useDismissLayer } from "@/components/ui/use-dismiss-layer.ts";
import {
  fetchNotifications,
  markNotificationsRead,
  notificationGroupSummary,
  type NotificationGroup,
  type NotificationList,
} from "@/lib/notifications-api.ts";
import { useSession } from "@/query/session.ts";

const ROW_BUTTON =
  "flex h-[34px] w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-[13.5px] whitespace-nowrap text-fg-muted transition-colors duration-120 hover:bg-hover hover:text-fg";
const SMALL_BUTTON =
  "cursor-pointer rounded-sm border border-line px-1.5 py-0.5 text-[11.5px] text-fg-muted transition-colors duration-120 hover:border-line-strong hover:text-fg disabled:cursor-default disabled:opacity-50";

export function NotificationsMenu() {
  const session = useSession();
  const userId = session.data?.id ?? null;
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<NotificationList | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const panelId = useId();
  const close = useCallback(() => setOpen(false), []);
  useDismissLayer(open, close, DISMISS_LEVEL.panel);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await fetchNotifications(signal);
      setList(next);
      setError(false);
    } catch {
      if (signal?.aborted === true) return;
      setError(true);
    }
  }, []);

  useEffect(() => {
    if (userId === null) return;
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh, userId]);

  useEffect(() => {
    if (!open || userId === null) return;
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [open, refresh, userId]);

  if (userId === null) return null;
  const unreadCount = list?.unreadCount ?? 0;

  const runMark = async (input: { ids?: string[]; all?: boolean }) => {
    setBusy(true);
    try {
      await markNotificationsRead(input);
      await refresh();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const markGroup = (group: NotificationGroup) => {
    const ids = group.events.flatMap((event) => (event.readAt === null ? [event.id] : []));
    if (ids.length > 0) void runMark({ ids });
  };

  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-label="Notifications"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        data-unread-count={unreadCount}
        onClick={() => setOpen((value) => !value)}
        className={ROW_BUTTON}
      >
        <Icon name="bell" className="size-4 shrink-0" />
        Notifications
        {unreadCount > 0 ? (
          <span
            data-notifications-unread={unreadCount}
            className="ml-auto rounded-full bg-accent px-1.5 font-mono text-[11px] font-medium text-bg"
          >
            {unreadCount}
          </span>
        ) : null}
      </button>
      {open
        ? createPortal(
            <div className="scope-side contents">
              <div
                id={panelId}
                role="dialog"
                aria-label="Notifications"
                data-notifications-panel=""
                className="fixed right-4 bottom-4 z-50 grid max-h-[70dvh] w-[min(380px,calc(100vw-24px))] gap-2 overflow-y-auto rounded-xl border border-line-strong bg-bg-raised p-3 text-fg shadow-bar"
              >
                <div className="flex items-center justify-between gap-2">
                  <strong className="text-[13px] font-medium">Notifications</strong>
                  <span className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void runMark({ all: true })}
                      disabled={busy || unreadCount === 0}
                      className={SMALL_BUTTON}
                    >
                      Mark all as read
                    </button>
                    <button type="button" aria-label="Close notifications" onClick={close} className={SMALL_BUTTON}>
                      Close
                    </button>
                  </span>
                </div>
                {error ? (
                  <p role="status" className="m-0 text-[12.5px] text-fg-muted">
                    Notifications are unavailable right now.
                  </p>
                ) : null}
                {list === null ? (
                  <p className="m-0 text-[12.5px] text-fg-muted">Loading notifications…</p>
                ) : list.groups.length === 0 ? (
                  <p className="m-0 text-[12.5px] text-fg-muted">No notifications yet.</p>
                ) : (
                  <ul className="m-0 grid list-none gap-1.5 p-0">
                    {list.groups.map((group) => (
                      <li
                        key={group.groupKey}
                        data-notification-group={group.groupKey}
                        data-unread={group.unreadCount > 0 ? "true" : "false"}
                        className="grid gap-1 rounded-md border border-line px-2.5 py-2"
                      >
                        <a
                          href={`/edit/${group.artifactId}`}
                          className="text-[13px] font-medium text-fg no-underline hover:underline"
                        >
                          {group.artifactTitle === "" ? "Untitled" : group.artifactTitle}
                        </a>
                        <p className="m-0 text-[12.5px] text-fg-muted">{notificationGroupSummary(group)}</p>
                        <p className="m-0 text-[11.5px] text-fg-subtle">
                          {group.count > 1 ? `${group.count} events · ` : ""}
                          {group.unreadCount > 0 ? `${group.unreadCount} unread` : "Read"}
                        </p>
                        {group.unreadCount > 0 ? (
                          <button
                            type="button"
                            onClick={() => markGroup(group)}
                            disabled={busy}
                            className={`${SMALL_BUTTON} justify-self-start`}
                          >
                            Mark as read
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
