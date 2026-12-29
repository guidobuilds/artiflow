let current = null;
const pending = [];
const layoutPending = [];

const sameDeps = (left, right) => {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  return left.every((entry, at) => Object.is(entry, right[at]));
};

const flush = () => {
  while (layoutPending.length > 0) layoutPending.shift()();
  while (pending.length > 0) pending.shift()();
};

const slot = () => {
  const owner = current;
  const at = owner.index;
  owner.index += 1;
  if (owner.cells[at] === undefined) owner.cells[at] = { value: undefined, ready: false, deps: undefined };
  return owner.cells[at];
};

export const canvasHookRuntime = {
  cells: [],
  index: 0,
  component: null,
  props: null,
  value: undefined,
  mount(component, props) {
    canvasHookRuntime.component = component;
    canvasHookRuntime.props = props;
    canvasHookRuntime.render();
    return canvasHookRuntime.value;
  },
  render() {
    current = canvasHookRuntime;
    canvasHookRuntime.index = 0;
    canvasHookRuntime.value = canvasHookRuntime.component(canvasHookRuntime.props);
    current = null;
    flush();
  },
  invalidate() {
    canvasHookRuntime.render();
  },
  unmount() {
    for (const cell of canvasHookRuntime.cells) {
      if (typeof cell?.cleanup === "function") {
        const cleanup = cell.cleanup;
        cell.cleanup = undefined;
        cleanup();
      }
    }
    canvasHookRuntime.cells = [];
    canvasHookRuntime.index = 0;
    canvasHookRuntime.component = null;
    canvasHookRuntime.props = null;
    canvasHookRuntime.value = undefined;
  },
};

export function useState(initial) {
  const cell = slot();
  if (!cell.ready) {
    cell.value = typeof initial === "function" ? initial() : initial;
    cell.ready = true;
  }
  const set = (next) => {
    const value = typeof next === "function" ? next(cell.value) : next;
    if (Object.is(value, cell.value)) return;
    cell.value = value;
    canvasHookRuntime.invalidate();
  };
  return [cell.value, set];
}

export function useRef(initial) {
  const cell = slot();
  if (!cell.ready) {
    cell.value = { current: initial };
    cell.ready = true;
  }
  return cell.value;
}

export function useCallback(fn, deps) {
  const cell = slot();
  if (!cell.ready || !sameDeps(cell.deps, deps)) {
    cell.value = fn;
    cell.deps = deps;
    cell.ready = true;
  }
  return cell.value;
}

export function useMemo(fn, deps) {
  const cell = slot();
  if (!cell.ready || !sameDeps(cell.deps, deps)) {
    cell.value = fn();
    cell.deps = deps;
    cell.ready = true;
  }
  return cell.value;
}

const schedule = (queue, effect, deps) => {
  const cell = slot();
  if (cell.ready && sameDeps(cell.deps, deps)) return;
  cell.deps = deps;
  cell.ready = true;
  queue.push(() => {
    if (typeof cell.cleanup === "function") {
      const cleanup = cell.cleanup;
      cell.cleanup = undefined;
      cleanup();
    }
    const next = effect();
    cell.cleanup = typeof next === "function" ? next : undefined;
  });
};

export const useEffect = (effect, deps) => schedule(pending, effect, deps);

export const useLayoutEffect = (effect, deps) => schedule(layoutPending, effect, deps);

export const createContext = (value) => ({ Provider: () => null, value });

export const useContext = (context) => context.value;

export const createElement = () => null;

export default { useState, useRef, useCallback, useMemo, useEffect, useLayoutEffect, createElement };
