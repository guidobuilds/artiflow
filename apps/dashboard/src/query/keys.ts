import { DEFAULT_TAB_ID } from "../lib/viewer-tabs.ts";

export type UserDirectoryFilter = {
  page: number;
  search: string;
  role: string | null;
  status: string | null;
  method: string | null;
};

const auth = ["auth"] as const;
const artifact = ["artifact"] as const;
const library = ["library"] as const;
const account = ["account"] as const;
const admin = ["admin"] as const;

export const queryKeys = {
  auth: {
    all: auth,
    session: [...auth, "session"] as const,
    capabilities: [...auth, "capabilities"] as const,
    passwordPolicy: [...auth, "password-policy"] as const,
    invitation: (token: string) => [...auth, "invitation", token] as const,
    passwordReset: (token: string) => [...auth, "password-reset", token] as const,
    oauthClient: (clientId: string) => [...auth, "oauth-client", clientId] as const,
    oauthResume: (search: string) => [...auth, "oauth-resume", search] as const,
  },
  artifact: {
    all: artifact,
    byId: (artifactId: string) => [...artifact, artifactId] as const,
    shares: (artifactId: string) => [...artifact, artifactId, "shares"] as const,
    links: (artifactId: string) => [...artifact, artifactId, "links"] as const,
    comments: (artifactId: string, revisionId?: string, tabId?: string) => {
      const base = [...artifact, artifactId, "comments"] as const;
      if (revisionId === undefined) return base;
      return tabId === undefined || tabId === DEFAULT_TAB_ID
        ? ([...base, revisionId] as const)
        : ([...base, revisionId, tabId] as const);
    },
    people: (artifactId: string) => [...artifact, artifactId, "people"] as const,
    document: (artifactId: string, tabId?: string) =>
      tabId === undefined || tabId === DEFAULT_TAB_ID
        ? ([...artifact, artifactId, "document"] as const)
        : ([...artifact, artifactId, "document", tabId] as const),
    tabs: (artifactId: string) => [...artifact, artifactId, "tabs"] as const,
    suggestions: (artifactId: string, tabId: string) => [...artifact, artifactId, "suggestions", tabId] as const,
    revisionDocument: (artifactId: string, revisionId: string) =>
      [...artifact, artifactId, "revision-document", revisionId] as const,
    revisions: (artifactId: string) => [...artifact, artifactId, "revisions"] as const,
    docHistory: (artifactId: string) => [...artifact, artifactId, "doc-history"] as const,
    docSuggestions: (artifactId: string, tabId?: string, groupBy?: string) => {
      const base = [...artifact, artifactId, "doc-suggestions"] as const;
      if (tabId === undefined) return base;
      return groupBy === undefined ? ([...base, tabId] as const) : ([...base, tabId, groupBy] as const);
    },
    scene: (artifactId: string) => [...artifact, artifactId, "scene"] as const,
    refusedEdit: (artifactId: string, editId: string | null, seq: number | null) =>
      ["artifact", artifactId, "refused-edit", editId, seq] as const,
    artboardPick: (artifactId: string, frameId: string | null, seq: number) =>
      [...artifact, artifactId, "artboard-pick", frameId, seq] as const,
    published: (artifactId: string, revisionId?: string | null) =>
      revisionId === undefined || revisionId === null || revisionId === ""
        ? ([...artifact, artifactId, "published"] as const)
        : ([...artifact, artifactId, "published", revisionId] as const),
    detail: (artifactId: string) => [...artifact, artifactId, "detail"] as const,
    htmlDocument: (artifactId: string, revision: string | null) =>
      revision === null || revision === ""
        ? ([...artifact, artifactId, "html-document", "live"] as const)
        : ([...artifact, artifactId, "html-document", revision] as const),
  },
  library: {
    all: library,
    owned: [...library, "owned"] as const,
    shared: [...library, "shared"] as const,
  },
  account: {
    all: account,
    sessions: [...account, "sessions"] as const,
  },
  admin: {
    all: admin,
    users: (filter: UserDirectoryFilter) => [...admin, "users", filter] as const,
    invitations: [...admin, "invitations"] as const,
    access: [...admin, "access"] as const,
    sso: [...admin, "sso"] as const,
    passwordPolicy: [...admin, "password-policy"] as const,
    email: [...admin, "email"] as const,
    sessions: (userId: string) => [...admin, "sessions", userId] as const,
  },
};
