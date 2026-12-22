import type { DeliveryNotice } from "../../email-delivery.ts";

export function DeliveryMessage({ notice }: { notice: DeliveryNotice | null }) {
  if (notice === null) return null;
  return notice.tone === "alert" ? (
    <p role="alert" className="text-[13px] [overflow-wrap:anywhere] text-danger-text">
      {notice.text}
    </p>
  ) : (
    <p role="status" className="text-[13px] [overflow-wrap:anywhere] text-fg-muted">
      {notice.text}
    </p>
  );
}
