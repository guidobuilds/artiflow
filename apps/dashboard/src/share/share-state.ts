import { useEffect, useRef, useState, type RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import {
  createLink,
  listLinks,
  patchLink,
  revokeLink,
  rotateLink,
  type LinkPatch,
  type PublicLinkRow,
  type ShareGrant,
} from "../lib/auth-client.ts";
import { snapshotDocPinnedVersion } from "../doc/doc-api.ts";
import { DOC_CURRENT_VERSION } from "../doc/doc-pin-options.ts";
import { useToast } from "../components/ui/toast.tsx";
import { queryKeys } from "../query/keys.ts";
import { invalidateLinkList, shareRows } from "../query/shares.ts";
import { copyAddress } from "./share-clipboard.ts";
import { SHARE_TITLE_FOCUS, useShareFocus } from "./share-focus.ts";
import { forgetRevealedLinkUrl, rememberRevealedLinkUrl, revealedLinkUrlOf } from "./share-link-memory.ts";
import {
  activeLinksOf,
  addedTabsOf,
  createInputOf,
  defaultLinkDraft,
  draftOfLink,
  linkCapabilitiesOf,
  linkNameOf,
  patchOf,
  previewSentenceOf,
  previewSrcOf,
  sameDraft,
  SHARE_TEXT,
  snapshotFor,
  withContent,
  type LinkDraft,
} from "./share-model.ts";
import { SHARE_TIMEOUT, useSharePeople } from "./share-people.ts";
import { settleCreate, settleRenew, settleSave, settleTurnOff, snapshotRefusal } from "./share-requests.ts";
import { useShareableContent } from "./shareable-content.ts";

type LeaveTo = "root" | "close" | "create" | "renew";
type EditView = { name: "create"; customize: boolean } | { name: "link"; linkId: string };

export type ShareConfirm =
  | { kind: "turn-off" | "renew" | "add-tabs"; from: EditView; linkId: string }
  | { kind: "remove"; grant: ShareGrant }
  | { kind: "discard"; from: EditView; to: LeaveTo; focus: string | null };

export type ShareView =
  | { name: "root" }
  | EditView
  | {
      name: "created";
      linkId: string;
      url: string;
      copied: boolean;
      renewed: boolean;
      draft: LinkDraft;
      pinnedNumber: number | null;
    }
  | { name: "confirm"; confirm: ShareConfirm };

export type ShareGuard = { dirty: () => boolean; hold: () => boolean };

const ROOT: ShareView = { name: "root" };
export const linkFocus = (linkId: string): string => `link:${linkId}`;
export const roleFocus = (grantId: string): string => `role:${grantId}`;

const focusedKey = (): string | null =>
  typeof document === "undefined"
    ? null
    : (document.activeElement?.closest("[data-share-focus]")?.getAttribute("data-share-focus") ?? null);

export function useShare({
  artifactId,
  title,
  kind,
  currentTabId,
  onClose,
  guard,
  rootRef,
  titleRef,
}: {
  artifactId: string;
  title: string;
  kind: string;
  currentTabId?: string;
  onClose: () => void;
  guard?: RefObject<ShareGuard | null>;
  rootRef: RefObject<HTMLElement | null>;
  titleRef: RefObject<HTMLElement | null>;
}) {
  const { toast } = useToast();
  const client = useQueryClient();
  const can = linkCapabilitiesOf(kind);
  const content = useShareableContent({ artifactId, kind, currentTabId });
  const { doc, versions, versionsState, tabNameOf, initialTabId } = content;
  const { focusOn, focusNow } = useShareFocus(rootRef, titleRef);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const [view, setView] = useState<ShareView>(ROOT);
  const [busy, setBusy] = useState<string | null>(null);
  const working = useRef(false);
  const [lost, setLost] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newDraft, setNewDraft] = useState<LinkDraft | null>(null);
  const [edit, setEdit] = useState<{ linkId: string; baseline: LinkDraft; draft: LinkDraft } | null>(null);
  const [copyBlocked, setCopyBlocked] = useState(false);
  const [preview, setPreview] = useState<{ src: string; sentence: string } | null>(null);

  const begin = (work: string): boolean => {
    if (working.current) return false;
    working.current = true;
    setBusy(work);
    return true;
  };
  const finish = () => {
    working.current = false;
    setBusy(null);
  };
  const show = (next: ShareView, ...focus: string[]) => {
    setError(null);
    setCopyBlocked(false);
    setView(next);
    focusOn(...(focus.length === 0 ? [SHARE_TITLE_FOCUS] : focus));
  };
  const tellIfClosed = (message: string): boolean => {
    if (mounted.current) return false;
    toast(message, { tone: "error" });
    return true;
  };
  const loseAccess = () => {
    if (tellIfClosed(SHARE_TEXT.accessLost)) return;
    setLost(true);
    setView(ROOT);
    setPreview(null);
    focusOn(SHARE_TITLE_FOCUS);
  };

  const people = useSharePeople({
    artifactId,
    client,
    toast,
    begin,
    finish,
    focusOn,
    tellIfClosed,
    onLost: loseAccess,
  });

  const linksKey = queryKeys.artifact.links(artifactId);
  const linkQuery = useQuery({
    queryKey: queryKeys.artifact.links(artifactId),
    queryFn: () => listLinks(artifactId, SHARE_TIMEOUT),
    refetchOnMount: "always",
  });
  const links = shareRows(linkQuery.data);
  const activeLinks = links.kind === "ready" ? activeLinksOf(links.rows) : [];
  const readLinks = async () => {
    await client.cancelQueries({ queryKey: linksKey });
    return client.fetchQuery({ queryKey: linksKey, queryFn: () => listLinks(artifactId, SHARE_TIMEOUT), staleTime: 0 });
  };
  const linkOf = (linkId: string): PublicLinkRow | null => activeLinks.find((link) => link.id === linkId) ?? null;

  const accessLost =
    lost ||
    (people.shares.kind === "error" && people.shares.code === "not_found") ||
    (links.kind === "error" && links.code === "not_found");

  const defaults = defaultLinkDraft(initialTabId);
  const createDraft = newDraft ?? defaults;
  const createDirty = newDraft !== null && !sameDraft(newDraft, defaults);
  const editDirty = edit !== null && !sameDraft(edit.draft, edit.baseline);

  const editing: EditView | null =
    view.name === "create" || view.name === "link"
      ? view
      : view.name === "confirm" && view.confirm.kind !== "remove"
        ? view.confirm.from
        : null;
  const dirty = !accessLost && (editing?.name === "create" ? createDirty : editing?.name === "link" && editDirty);

  const versionGone = (draft: LinkDraft): boolean => {
    const { content: chosen } = draft;
    return (
      chosen.mode === "version" &&
      versionsState === "ready" &&
      !versions.some((option) => option.value === chosen.versionId)
    );
  };

  const goRoot = (...focus: string[]) => {
    setNewDraft(null);
    setEdit(null);
    show(ROOT, ...focus);
  };

  const openCreate = () => {
    setNewDraft(null);
    setEdit(null);
    show({ name: "create", customize: false });
  };

  const openLink = (linkId: string) => {
    const link = linkOf(linkId);
    if (link === null) return;
    const baseline = draftOfLink(link, can);
    setNewDraft(null);
    setEdit({ linkId, baseline, draft: baseline });
    show({ name: "link", linkId });
  };

  const leaveTo = (from: EditView, to: LeaveTo) => {
    if (to === "close") {
      setNewDraft(null);
      setEdit(null);
      onClose();
      return;
    }
    if (to === "create") {
      openCreate();
      return;
    }
    if (to === "renew" && from.name === "link" && edit !== null) {
      setEdit({ ...edit, draft: edit.baseline });
      show({ name: "confirm", confirm: { kind: "renew", from, linkId: from.linkId } }, "confirm-cancel");
      return;
    }
    goRoot(from.name === "link" ? linkFocus(from.linkId) : "create-link");
  };

  const leave = (to: LeaveTo): boolean => {
    if (working.current) {
      if (to === "close") onClose();
      return to === "close";
    }
    if (editing === null || !dirty) {
      if (editing === null) {
        if (to === "close") onClose();
        return true;
      }
      leaveTo(editing, to);
      return true;
    }
    const focus = focusedKey();
    show({ name: "confirm", confirm: { kind: "discard", from: editing, to, focus } }, "confirm-cancel");
    return false;
  };

  const requestClose = () => {
    if (view.name === "confirm" && view.confirm.kind === "discard") {
      focusOn("confirm-cancel");
      return;
    }
    leave("close");
  };

  const goBack = () => {
    if (working.current) return;
    if (accessLost || view.name === "root") {
      onClose();
      return;
    }
    if (view.name === "confirm") {
      const { confirm } = view;
      if (confirm.kind === "remove") goRoot(roleFocus(confirm.grant.id));
      else
        show(
          confirm.from,
          confirm.kind === "discard"
            ? (confirm.focus ?? SHARE_TITLE_FOCUS)
            : confirm.kind === "add-tabs"
              ? "save"
              : confirm.kind,
        );
      return;
    }
    if (view.name === "created") {
      goRoot(linkFocus(view.linkId), "links-title");
      return;
    }
    if (view.name === "create" && view.customize) {
      show({ name: "create", customize: false }, "customize");
      return;
    }
    leave("root");
  };

  const guarded = useRef<ShareGuard>({ dirty: () => false, hold: () => false });
  guarded.current = {
    dirty: () => dirty,
    hold: () => {
      if (!dirty) return false;
      requestClose();
      return true;
    },
  };
  useEffect(() => {
    if (guard === undefined) return;
    guard.current = { dirty: () => guarded.current.dirty(), hold: () => guarded.current.hold() };
    return () => {
      guard.current = null;
    };
  }, [guard]);

  const fail = (message: string) => {
    if (!tellIfClosed(message)) setError(message);
  };

  const pins = async (
    draft: LinkDraft,
    baseline: LinkDraft | null,
    fallback: string,
  ): Promise<Record<string, string> | null | false> => {
    const request = snapshotFor(draft, baseline, doc);
    if (request === null) return null;
    const result = await snapshotDocPinnedVersion(artifactId, request, SHARE_TIMEOUT);
    if (result.ok) return result.pinnedRevisions;
    const refusal = snapshotRefusal(result.error, fallback);
    if (refusal.kind === "lost") {
      const reread = await readLinks();
      if (!reread.ok && reread.code === "not_found") {
        loseAccess();
        return false;
      }
      fail(fallback);
      return false;
    }
    if (refusal.kind === "failed") {
      if (refusal.message === SHARE_TEXT.tabsGone) content.retryTabs();
      fail(refusal.message);
    }
    return false;
  };

  const revealed = async (
    linkId: string,
    url: string,
    { draft, renewed, pinnedNumber }: { draft: LinkDraft; renewed: boolean; pinnedNumber: number | null },
  ) => {
    rememberRevealedLinkUrl(artifactId, linkId, url);
    const copied = await copyAddress(url);
    if (!mounted.current) {
      toast(renewed ? "Address renewed" : copied ? "Link created and copied" : "Link created");
      return;
    }
    setNewDraft(null);
    setEdit(null);
    show(
      { name: "created", linkId, url, copied, renewed, draft, pinnedNumber },
      copied ? SHARE_TITLE_FOCUS : "address",
    );
  };

  const create = async () => {
    if (versionGone(createDraft) || createDraft.tabs.length === 0) return;
    if (content.tabsState !== "ready" || !begin("create")) return;
    setError(null);
    const snapshot = await pins(createDraft, null, SHARE_TEXT.createFailed);
    if (snapshot === false) return finish();
    const input = createInputOf(createDraft, can, snapshot);
    const settled = await settleCreate({
      create: () => createLink(artifactId, input, SHARE_TIMEOUT),
      readLinks,
      input,
      known: activeLinks.map((link) => link.id),
    });
    if (settled.kind === "lost") {
      finish();
      return loseAccess();
    }
    if (settled.kind !== "done") {
      finish();
      return fail(settled.kind === "failed" ? settled.message : SHARE_TEXT.createFailed);
    }
    const { linkId, address } = settled.value;
    if (address === null) {
      finish();
      goRoot(linkFocus(linkId), "links-title");
      return fail(SHARE_TEXT.createHidden);
    }
    void invalidateLinkList(client, artifactId);
    await revealed(linkId, address.url, {
      draft: createDraft,
      renewed: false,
      pinnedNumber: address.pinnedRevisionNumber,
    });
    finish();
  };

  const save = async (confirmed = false) => {
    if (edit === null || !editDirty || versionGone(edit.draft) || edit.draft.tabs.length === 0) return;
    const link = linkOf(edit.linkId);
    if (link === null) return linkGone();
    const from: EditView = { name: "link", linkId: edit.linkId };
    if (!confirmed && addedTabsOf(edit.draft, edit.baseline).length > 0) {
      show({ name: "confirm", confirm: { kind: "add-tabs", from, linkId: edit.linkId } }, "confirm-cancel");
      return;
    }
    if (!begin("save")) return;
    if (confirmed) show(from, "save");
    setError(null);
    const snapshot = await pins(edit.draft, edit.baseline, SHARE_TEXT.saveFailed);
    if (snapshot === false) return finish();
    const patch: LinkPatch = patchOf(edit.draft, edit.baseline, link, can, snapshot);
    const settled = await settleSave({
      save: () => patchLink(artifactId, link.id, patch, SHARE_TIMEOUT),
      readLinks,
      linkId: link.id,
      patch,
    });
    finish();
    if (settled.kind === "lost") return loseAccess();
    if (settled.kind === "gone") return linkGone();
    if (settled.kind === "failed") return fail(settled.message);
    const pinned = edit.draft.content.mode !== "live";
    const baseline: LinkDraft =
      settled.value === null
        ? { ...edit.draft, content: pinned ? { mode: "keep" } : { mode: "live" } }
        : draftOfLink(settled.value, can);
    setEdit({ linkId: link.id, baseline, draft: baseline });
    show(from);
    toast("Changes saved");
  };

  const linkGone = () => {
    void invalidateLinkList(client, artifactId);
    goRoot("links-title");
    toast(SHARE_TEXT.linkGone, { tone: "info" });
  };

  const turnOff = async (linkId: string) => {
    if (!begin("turn-off")) return;
    setError(null);
    const index = activeLinks.findIndex((link) => link.id === linkId);
    const next = activeLinks[index + 1] ?? activeLinks[index - 1];
    const settled = await settleTurnOff({
      turnOff: () => revokeLink(artifactId, linkId, SHARE_TIMEOUT),
      readLinks,
      linkId,
    });
    finish();
    if (settled.kind === "lost") return loseAccess();
    if (settled.kind === "failed") return fail(settled.message);
    forgetRevealedLinkUrl(artifactId, linkId);
    client.setQueryData<typeof linkQuery.data>(linksKey, (current) =>
      current?.ok ? { ...current, value: current.value.filter((link) => link.id !== linkId) } : current,
    );
    void invalidateLinkList(client, artifactId);
    goRoot(next === undefined ? "links-title" : linkFocus(next.id), "links-title");
    toast("Link turned off");
  };

  const renew = async (linkId: string) => {
    const link = linkOf(linkId);
    if (link === null) return linkGone();
    if (!begin("renew")) return;
    setError(null);
    const settled = await settleRenew({
      renew: () => rotateLink(artifactId, linkId, SHARE_TIMEOUT),
      readLinks,
      linkId,
      known: activeLinks.map((row) => row.id),
    });
    if (settled.kind !== "done") {
      finish();
      if (settled.kind === "lost") return loseAccess();
      if (settled.kind === "gone") return linkGone();
      return fail(settled.message);
    }
    forgetRevealedLinkUrl(artifactId, linkId);
    const { linkId: nextId, address } = settled.value;
    if (address === null) {
      finish();
      goRoot(linkFocus(nextId), "links-title");
      return fail(SHARE_TEXT.renewHidden);
    }
    void invalidateLinkList(client, artifactId);
    await revealed(nextId, address.url, {
      draft: draftOfLink(link, can),
      renewed: true,
      pinnedNumber: link.pinnedRevisionNumber,
    });
    finish();
  };

  const remove = async (grant: ShareGrant) => {
    const rows = people.shares.kind === "ready" ? people.shares.rows : [];
    const index = rows.findIndex((row) => row.id === grant.id);
    const next = rows[index + 1] ?? rows[index - 1];
    setError(null);
    const { removed, message } = await people.removeGrant(grant);
    if (message !== null) return fail(message);
    if (!removed) return;
    goRoot(next === undefined ? "people-title" : roleFocus(next.id), "people-title");
  };

  const copyLink = async (linkId: string, url: string, focus: string) => {
    if (await copyAddress(url)) {
      setCopyBlocked(false);
      toast("Link copied");
      focusOn(focus);
      return;
    }
    if (view.name === "root") openLink(linkId);
    setCopyBlocked(true);
    focusOn("address");
  };

  const choosePinned = (draft: LinkDraft, baseline: LinkDraft | null): LinkDraft => {
    if (baseline?.content.mode === "keep") return withContent(draft, { mode: "keep" });
    const versionId = doc ? DOC_CURRENT_VERSION : versions[0]?.value;
    return versionId === undefined ? draft : withContent(draft, { mode: "version", versionId });
  };

  const openPreview = (draft: LinkDraft, link: PublicLinkRow | null) =>
    setPreview({
      src: previewSrcOf({ artifactId, draft, link, can, doc }),
      sentence: previewSentenceOf(draft, link, versions, can),
    });

  return {
    artifactId,
    title,
    kind,
    can,
    content,
    people,
    links,
    activeLinks,
    linkOf,
    linkName: (link: PublicLinkRow) => linkNameOf(link, can, tabNameOf),
    addressOf: (linkId: string) => revealedLinkUrlOf(artifactId, linkId),
    retryAccess: () => {
      void people.shareQuery.refetch();
      void linkQuery.refetch();
    },
    retrying: people.shareQuery.isFetching || linkQuery.isFetching,
    accessLost,
    view,
    show,
    busy,
    error,
    createDraft,
    createDirty,
    setCreateDraft: (draft: LinkDraft) => {
      setError(null);
      setNewDraft(draft);
    },
    resetCreateDraft: () => {
      setError(null);
      setNewDraft(null);
    },
    edit,
    editDirty,
    setEditDraft: (draft: LinkDraft) => {
      setError(null);
      if (edit !== null) setEdit({ ...edit, draft });
    },
    versionGone,
    choosePinned,
    openCreate,
    openLink,
    leave,
    discard: (confirm: Extract<ShareConfirm, { kind: "discard" }>) => {
      setNewDraft(null);
      leaveTo(confirm.from, confirm.to);
    },
    cancelCreate: () => goRoot("create-link"),
    goBack,
    requestClose,
    create,
    save,
    turnOff,
    renew,
    remove,
    copyLink,
    copyBlocked,
    preview,
    openPreview,
    closePreview: () => setPreview(null),
    focusOn,
    focusNow,
  };
}

export type ShareState = ReturnType<typeof useShare>;
