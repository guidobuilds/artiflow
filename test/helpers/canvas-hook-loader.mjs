export async function resolve(specifier, context, nextResolve) {
  if (specifier === "react") {
    return { url: new URL("./canvas-hook-runtime.mjs", import.meta.url).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
