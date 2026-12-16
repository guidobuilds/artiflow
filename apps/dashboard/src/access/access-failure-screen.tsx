import { accessFailureOf } from "@artiflow/domain/artifact-access";
import { AccessScreen } from "./access-screen.tsx";

export function AccessFailureScreen({
  code,
  version = false,
  onRetry,
}: {
  code: string;
  version?: boolean;
  onRetry?: () => void;
}) {
  const decision = accessFailureOf({
    code: version && code === "not_found" ? "revision_not_found" : code,
    state: "closed",
    access: "missing",
  });
  if (decision.kind !== "screen") return null;
  return <AccessScreen reason={decision.reason} onRetry={onRetry} />;
}
