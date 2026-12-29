import { ShareSession, type ShareSessionProps } from "./share-session.tsx";

export function ShareWindow({ open, ...session }: Omit<ShareSessionProps, "surface"> & { open: boolean }) {
  return open ? <ShareSession surface="popover" {...session} /> : null;
}
