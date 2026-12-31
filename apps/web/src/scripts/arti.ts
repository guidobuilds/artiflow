export interface Spot {
  id: string;
  element: Element;
  at: readonly [number, number];
  line?: string;
  ground?: "light" | "dark";
  click?: () => void;
}

interface Ride {
  element: Element;
  animation: Animation;
  back: boolean;
}

const TRAVEL = { base: 320, perPixel: 0.4, max: 800 };
const SETTLE = 900;
const TALK = 3500;
const LETTER = 32;
const PAUSE = 600;
const HEADER = 76;
const EDGE = 12;
const EASING = "cubic-bezier(0.16, 1, 0.3, 1)";
const glide = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);

export function createArti(layer: HTMLElement, find: () => Spot | null) {
  const box = layer.querySelector<HTMLElement>("[data-box]")!;
  const text = layer.querySelector<HTMLElement>("[data-line]")!;
  const pointer = layer.querySelector<SVGElement>("[data-pointer]")!;
  const ring = layer.querySelector<HTMLElement>("[data-ring]")!;
  let spot: Spot | null = null;
  let ride: Ride | null = null;
  let position: { x: number; y: number } | null = null;
  let offset = { x: 0, y: 0 };
  let started = 0;
  let duration = 0;
  let arrived = false;
  let frame = 0;
  let quiet = 0;

  const hush = () => {
    clearTimeout(quiet);
    layer.classList.remove("is-talking", "is-typing");
  };

  const talk = (line: string) => {
    hush();
    const words = (line.match(/\[[^\]]+\]|[^\s[\]]+/g) ?? []).map((part) => {
      const word = document.createElement("span");
      const typed = document.createElement("i");
      const rest = document.createElement("s");
      word.classList.toggle("chip", part.startsWith("["));
      word.hidden = true;
      word.append(typed, rest);
      return { word, typed, rest, letters: part.replace(/[[\]]/g, "") };
    });
    text.replaceChildren(...words.flatMap(({ word }) => [word, " "]));
    layer.classList.add("is-talking", "is-typing");

    const type = (index: number, length: number) => {
      const current = words[index];
      if (!current) {
        layer.classList.remove("is-typing");
        quiet = window.setTimeout(() => {
          hush();
          draw();
        }, TALK);
        return;
      }
      current.typed.textContent = current.letters.slice(0, length);
      current.rest.textContent = current.letters.slice(length);
      current.word.classList.add("is-current");
      words[index - 1]?.word.classList.remove("is-current");
      if (current.word.hidden) {
        current.word.hidden = false;
        draw();
      }
      const finished = length === current.letters.length;
      quiet = window.setTimeout(() => type(finished ? index + 1 : index, finished ? 1 : length + 1), LETTER);
    };
    type(0, 1);
  };

  const press = (run: () => void) => {
    const pressed = spot?.id;
    setTimeout(() => {
      if (spot?.id !== pressed) return;
      pointer.animate([{}, { scale: 0.8 }, {}], { duration: 260 });
      ring.animate(
        [
          { opacity: 0.9, scale: 0.3 },
          { opacity: 0, scale: 1.2 },
        ],
        { duration: 460, easing: EASING },
      );
      run();
    }, PAUSE);
  };

  const target = () => {
    if (!spot) return null;
    const riding = ride?.element === spot.element && ride.animation.playState === "running";
    const rect = spot.element.getBoundingClientRect();
    const progress = riding ? (ride?.animation.effect?.getComputedTiming().progress ?? 1) : 0;
    const across = riding ? (ride?.back ? 1 - progress : progress) : spot.at[0] / 100;
    const y = rect.top + (rect.height * spot.at[1]) / 100;
    const floor = innerHeight - 72;
    return {
      x: Math.min(innerWidth - 32, Math.max(EDGE, rect.left + rect.width * across)),
      y: Math.min(y, floor),
      riding,
      leading: y > floor,
      gone: y < HEADER,
    };
  };

  const place = (x: number, y: number) => {
    layer.style.transform = `translate(${x}px, ${y}px)`;
    const right = innerWidth - EDGE - box.offsetWidth - x;
    const below = y + 24 + box.offsetHeight < innerHeight - EDGE;
    box.style.transform = `translate(${Math.min(16, right)}px, ${below ? 0 : -36 - box.offsetHeight}px)`;
  };

  function draw() {
    const next = target();
    layer.classList.toggle("is-here", Boolean(next && !next.gone));
    if (!next) return;
    const elapsed = performance.now() - started;
    const done = Math.min(1, elapsed / duration);
    const left = 1 - glide(done);
    const arc = Math.sin(Math.PI * done) * Math.min(48, Math.hypot(offset.x, offset.y) * 0.1);
    position = { x: next.x + offset.x * left, y: next.y + offset.y * left - arc };
    place(position.x, position.y);
    if (done === 1 && !arrived && !next.riding && !next.leading && !next.gone) {
      arrived = true;
      if (spot?.click) press(spot.click);
      if (spot?.line) talk(spot.line);
      place(position.x, position.y);
    }
    if (next.riding || elapsed < Math.max(duration, SETTLE)) request();
  }

  function request() {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      draw();
    });
  }

  const travel = () => {
    arrived = false;
    started = performance.now();
    offset = { x: 0, y: 0 };
    const next = target();
    if (next && position) offset = { x: position.x - next.x, y: position.y - next.y };
    duration = Math.min(TRAVEL.max, TRAVEL.base + Math.hypot(offset.x, offset.y) * TRAVEL.perPixel);
  };

  return {
    refresh() {
      const next = find();
      const moved = next?.id !== spot?.id;
      spot = next;
      layer.dataset.ground = spot?.ground ?? "";
      if (moved) {
        hush();
        if (!spot) position = null;
        travel();
      }
      draw();
    },
    ride(element: Element, animation: Animation, back: boolean) {
      ride = { element, animation, back };
      animation.finished.then(
        () => {
          if (ride?.animation !== animation) return;
          ride = null;
          if (spot?.element !== element) return;
          travel();
          draw();
        },
        () => {},
      );
    },
  };
}
