import {
  commandCarriesCommentText,
  encodeCommand,
  parseBridgeMessage,
  type BridgeNonce,
  type FrameEvent,
  type ParentCommand,
} from "@artiflow/domain/html-bridge";

export function acceptFrameMessage(
  event: { data: unknown; source: unknown },
  input: { nonce: BridgeNonce; frame: unknown; budget?: { take(): boolean } },
): FrameEvent | null {
  const parsed = parseBridgeMessage(event.data, {
    nonce: input.nonce,
    source: event.source,
    frame: input.frame,
    budget: input.budget,
  });
  if (!parsed.ok) return null;
  const message = parsed.message;
  if (message.type === "pins" || message.type === "mode" || message.type === "focus") return null;
  return message;
}

export function encodeFrameCommand(command: ParentCommand, nonce: BridgeNonce): ReturnType<typeof encodeCommand> {
  if (commandCarriesCommentText(command)) throw new Error("A frame command must not carry comment text.");
  return encodeCommand(command, nonce);
}
