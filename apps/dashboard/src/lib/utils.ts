import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export { safeInternalPath } from "@artiflow/domain/artifact-access";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
