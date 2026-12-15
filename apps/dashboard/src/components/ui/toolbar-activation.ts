export const ACTIVATION_HANDLER_KEYS = [
  "onClick",
  "onPointerDown",
  "onMouseDown",
  "onKeyDown",
  "onKeyUp",
  "onPointerUp",
] as const;

export type ActivationHandlerKey = (typeof ACTIVATION_HANDLER_KEYS)[number];

export function withoutActivationHandlers<T extends Partial<Record<ActivationHandlerKey, unknown>>>(
  props: T,
): Omit<T, ActivationHandlerKey> {
  const next = { ...props };
  for (const key of ACTIVATION_HANDLER_KEYS) {
    delete next[key];
  }
  return next;
}
