import { useEffect } from "react";

const keyboardInsetOf = (): number => {
  if (typeof window === "undefined") return 0;
  const viewport = window.visualViewport;
  if (viewport === null || viewport === undefined) return 0;
  const hidden = window.innerHeight - (viewport.offsetTop + viewport.height);
  return Math.max(0, Math.ceil(hidden));
};

export function useDocKeyboardInset(): void {
  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const body = document.body;
    const apply = (): void => {
      body.style.setProperty("--toast-keyboard-inset", `${keyboardInsetOf()}px`);
    };
    const viewport = window.visualViewport;
    apply();
    viewport?.addEventListener("resize", apply);
    viewport?.addEventListener("scroll", apply);
    window.addEventListener("resize", apply);
    window.addEventListener("orientationchange", apply);
    return () => {
      viewport?.removeEventListener("resize", apply);
      viewport?.removeEventListener("scroll", apply);
      window.removeEventListener("resize", apply);
      window.removeEventListener("orientationchange", apply);
      body.style.removeProperty("--toast-keyboard-inset");
    };
  }, []);
}
