export type ShareFrame = "container" | "viewport";

export const frameSizes = (frame: ShareFrame) =>
  frame === "container"
    ? {
        h: "@max-[681px]:h-11",
        minH: "@max-[681px]:min-h-11",
        square: "@max-[681px]:h-11 @max-[681px]:w-11 @max-[681px]:min-w-11",
      }
    : {
        h: "max-[681px]:h-11",
        minH: "max-[681px]:min-h-11",
        square: "max-[681px]:h-11 max-[681px]:w-11 max-[681px]:min-w-11",
      };
