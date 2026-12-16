import { useRef } from "react";

export function useLastGood<T>(value: T | null | undefined): T | null {
  const last = useRef<T | null>(null);
  if (value !== null && value !== undefined) last.current = value;
  return value ?? last.current;
}
