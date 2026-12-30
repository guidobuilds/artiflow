import type { ShareRole } from "@artiflow/contracts/shares";

import type {
  CreateLinkInput,
  LinkPatch,
  ManageResult,
  PublicLinkRow,
  RevealedLink,
  ShareGrant,
} from "../lib/auth-client.ts";
import { activeLinksOf, linkMatchesPatch, SHARE_TEXT, tabsOfLink } from "./share-model.ts";

type Refusal = Extract<ManageResult<never>, { ok: false }>;
type Links = () => Promise<ManageResult<PublicLinkRow[]>>;
type People = () => Promise<ManageResult<ShareGrant[]>>;

export type Settled<T> =
  { kind: "done"; value: T } | { kind: "failed"; message: string } | { kind: "gone" } | { kind: "lost" };

const UNSURE = new Set(["network", "timeout", "unreadable_answer"]);

export const resultIsUnknown = (code: string): boolean => UNSURE.has(code) || /^http_5\d\d$/.test(code);

const failed = (message: string): { kind: "failed"; message: string } => ({ kind: "failed", message });

const readFailure = (result: Refusal, message: string): Settled<never> =>
  result.code === "not_found" ? { kind: "lost" } : failed(result.signInRequired ? result.error : message);

const contentRefusal = (code: string, fallback: string): string => {
  if (code === "revision_not_found" || code === "version_not_found") return SHARE_TEXT.versionGone;
  if (code === "version_tab_missing") return SHARE_TEXT.versionTabs;
  if (code === "invalid_tabs" || code === "invalid_pinned_revisions") return SHARE_TEXT.tabsGone;
  return fallback;
};

export const snapshotRefusal = (code: string, fallback: string): Settled<never> =>
  code === "artifact_not_found" || code === "not_found" || code === "forbidden"
    ? { kind: "lost" }
    : failed(contentRefusal(code, fallback));

export type CreatedLink = { linkId: string; address: RevealedLink | null };

export async function settleCreate({
  create,
  readLinks,
  input,
  known,
}: {
  create: () => Promise<ManageResult<RevealedLink>>;
  readLinks: Links;
  input: CreateLinkInput;
  known: readonly string[];
}): Promise<Settled<CreatedLink>> {
  const result = await create();
  if (result.ok) return { kind: "done", value: { linkId: result.value.linkId, address: result.value } };
  if (result.signInRequired) return failed(result.error);
  if (!resultIsUnknown(result.code))
    return result.code === "not_found"
      ? { kind: "lost" }
      : failed(contentRefusal(result.code, SHARE_TEXT.createFailed));
  const links = await readLinks();
  if (!links.ok) return readFailure(links, SHARE_TEXT.createUnknown);
  const tabs = input.tabs ?? [];
  const created = activeLinksOf(links.value).find(
    (link) =>
      !known.includes(link.id) &&
      link.name === (input.name ?? null) &&
      tabs.length === tabsOfLink(link).length &&
      tabs.every((tabId) => tabsOfLink(link).includes(tabId)),
  );
  return created === undefined
    ? failed(SHARE_TEXT.createFailed)
    : { kind: "done", value: { linkId: created.id, address: null } };
}

export async function settleSave({
  save,
  readLinks,
  linkId,
  patch,
}: {
  save: () => Promise<ManageResult<unknown>>;
  readLinks: Links;
  linkId: string;
  patch: LinkPatch;
}): Promise<Settled<PublicLinkRow | null>> {
  const result = await save();
  if (!result.ok && result.signInRequired) return failed(result.error);
  const links = await readLinks();
  if (!links.ok) return result.ok ? { kind: "done", value: null } : readFailure(links, SHARE_TEXT.saveUnknown);
  const link = activeLinksOf(links.value).find((row) => row.id === linkId);
  if (link === undefined) return { kind: "gone" };
  if (result.ok || (resultIsUnknown(result.code) && linkMatchesPatch(link, patch)))
    return { kind: "done", value: link };
  return failed(contentRefusal(result.code, SHARE_TEXT.saveFailed));
}

export async function settleTurnOff({
  turnOff,
  readLinks,
  linkId,
}: {
  turnOff: () => Promise<ManageResult<unknown>>;
  readLinks: Links;
  linkId: string;
}): Promise<Settled<null>> {
  const result = await turnOff();
  if (result.ok || result.code === "already_revoked") return { kind: "done", value: null };
  if (result.signInRequired) return failed(result.error);
  const links = await readLinks();
  if (!links.ok) return readFailure(links, SHARE_TEXT.turnOffUnknown);
  return activeLinksOf(links.value).some((link) => link.id === linkId)
    ? failed(SHARE_TEXT.turnOffFailed)
    : { kind: "done", value: null };
}

export async function settleRenew({
  renew,
  readLinks,
  linkId,
  known,
}: {
  renew: () => Promise<ManageResult<RevealedLink>>;
  readLinks: Links;
  linkId: string;
  known: readonly string[];
}): Promise<Settled<CreatedLink>> {
  const result = await renew();
  if (result.ok) return { kind: "done", value: { linkId: result.value.linkId, address: result.value } };
  if (result.signInRequired) return failed(result.error);
  const links = await readLinks();
  if (!links.ok) return readFailure(links, SHARE_TEXT.renewUnknown);
  const active = activeLinksOf(links.value);
  if (active.some((link) => link.id === linkId)) return failed(SHARE_TEXT.renewFailed);
  const replacement = active.find((link) => !known.includes(link.id));
  return resultIsUnknown(result.code) && replacement !== undefined
    ? { kind: "done", value: { linkId: replacement.id, address: null } }
    : { kind: "gone" };
}

const sameEmail = (left: string, right: string): boolean => left.trim().toLowerCase() === right.trim().toLowerCase();

export async function settleInvite({
  invite,
  readPeople,
  email,
}: {
  invite: () => Promise<ManageResult<ShareGrant>>;
  readPeople: People;
  email: string;
}): Promise<Settled<ShareGrant>> {
  const result = await invite();
  if (result.ok) return { kind: "done", value: result.value };
  if (result.signInRequired) return failed(result.error);
  if (!resultIsUnknown(result.code)) return result.code === "not_found" ? { kind: "lost" } : failed(result.error);
  const people = await readPeople();
  if (!people.ok) return readFailure(people, SHARE_TEXT.inviteUnknown);
  const grant = people.value.find((row) => sameEmail(row.email, email));
  return grant === undefined ? failed(SHARE_TEXT.inviteFailed) : { kind: "done", value: grant };
}

export async function settleRole({
  change,
  readPeople,
  grantId,
  role,
}: {
  change: () => Promise<ManageResult<unknown>>;
  readPeople: People;
  grantId: string;
  role: ShareRole;
}): Promise<Settled<null>> {
  const result = await change();
  if (result.ok) return { kind: "done", value: null };
  if (result.signInRequired) return failed(result.error);
  const people = await readPeople();
  if (!people.ok) return readFailure(people, SHARE_TEXT.roleUnknown);
  const grant = people.value.find((row) => row.id === grantId);
  if (grant === undefined) return { kind: "gone" };
  return grant.role === role ? { kind: "done", value: null } : failed(SHARE_TEXT.roleFailed);
}

export async function settleRemove({
  remove,
  readPeople,
  grantId,
}: {
  remove: () => Promise<ManageResult<unknown>>;
  readPeople: People;
  grantId: string;
}): Promise<Settled<null>> {
  const result = await remove();
  if (result.ok) return { kind: "done", value: null };
  if (result.signInRequired) return failed(result.error);
  const people = await readPeople();
  if (!people.ok) return readFailure(people, SHARE_TEXT.removeUnknown);
  return people.value.some((row) => row.id === grantId)
    ? failed(SHARE_TEXT.removeFailed)
    : { kind: "done", value: null };
}
