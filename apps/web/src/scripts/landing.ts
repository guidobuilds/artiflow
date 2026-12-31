import { createArti } from "./arti";
import { createTour } from "./tour";

const root = document.documentElement;
const all = <T extends HTMLElement>(selector: string, scope: ParentNode = document) => [
  ...scope.querySelectorAll<T>(selector),
];
const one = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
let guide = () => {};

function show(target: string) {
  const group = `${target.split(":")[0]}:`;
  for (const view of all(`[data-view^="${group}"]`)) view.classList.toggle("is-on", view.dataset.view === target);
  for (const button of all(`[data-pick^="${group}"]`))
    button.setAttribute("aria-pressed", String(button.dataset.pick === target));
  guide();
}

function setUpTheme() {
  const toggle = one("[data-theme-toggle]");
  const current = () =>
    root.dataset.theme === "light" ||
    (root.dataset.theme !== "dark" && matchMedia("(prefers-color-scheme: light)").matches)
      ? "light"
      : "dark";
  const label = () => toggle?.setAttribute("aria-label", `Switch to ${current() === "dark" ? "light" : "dark"} theme`);
  label();
  toggle?.addEventListener("click", () => {
    const next = current() === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    try {
      localStorage.setItem("starlight-theme", next);
    } catch {}
    label();
  });
}

function setUpMenus() {
  const menus = all<HTMLDetailsElement>("[data-menu]");
  const close = (except?: Node) => {
    for (const menu of menus) if (!except || !menu.contains(except)) menu.open = false;
  };
  document.addEventListener("pointerdown", (event) => close(event.target as Node));
  document.addEventListener("focusin", (event) => close(event.target as Node));
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const open = menus.find((menu) => menu.open);
    open?.querySelector("summary")?.focus();
    close();
  });
  for (const menu of menus) {
    menu.addEventListener("click", (event) => {
      if ((event.target as Element).closest("a")) menu.open = false;
    });
  }
}

function setUpHero() {
  const hero = one("[data-hero]");
  if (!hero) return () => {};
  let touched = false;
  let timers: number[] = [];
  const later = (run: () => void, delay: number) => timers.push(window.setTimeout(run, delay));

  const play = (id: string) => {
    timers.forEach(clearTimeout);
    timers = [];
    show(`hero:${id}`);
    const typed = hero.querySelector<HTMLElement>(`.ask[data-view="hero:${id}"] [data-typed]`);
    const shots = all(`.run[data-view="hero:${id}"] .shot`, hero);
    const prompt = typed?.previousElementSibling?.textContent ?? "";
    const stage = (last: number) => {
      shots.forEach((shot, i) => shot.classList.toggle("is-on", i <= last));
      hero.dataset.stage = String(last);
      guide();
    };
    hero.dataset.run = id;
    delete hero.dataset.next;
    if (!typed) return;
    if (still) {
      typed.textContent = prompt;
      stage(shots.length - 1);
      return;
    }
    typed.textContent = "";
    stage(0);
    hero.dataset.typing = "";
    for (let length = 1; length <= prompt.length; length++)
      later(
        () => {
          typed.textContent = prompt.slice(0, length);
          guide();
        },
        300 + length * 24,
      );
    const written = 300 + prompt.length * 24;
    for (let i = 1; i < shots.length; i++) later(() => stage(i), written + i * 1300);
    const finished = written + (shots.length - 1) * 1300;
    later(() => delete hero.dataset.typing, finished);
    if (id === "design" && !touched)
      later(() => {
        if (hero.getBoundingClientRect().bottom < innerHeight * 0.4) return;
        hero.dataset.next = "";
        guide();
      }, finished + 5500);
  };

  for (const button of all('[data-pick^="hero:"]'))
    button.addEventListener("click", () => {
      touched = true;
      play(button.dataset.pick?.split(":")[1] ?? "design");
    });
  play("design");
  hero.dataset.ready = "";
  return () => play("doc");
}

function setUpScroll(nextRun: () => void) {
  const steps = all("[data-step]");
  const flow = one("[data-flow]");
  const layer = one("[data-arti]");
  const stack = one("[data-scene] .stack");
  const accept = one("[data-accept]");
  const hotspot = one("[data-hotspot]");
  const acceptLabel = accept?.textContent ?? "";
  let step = -1;
  let accepted = false;
  let compared = still;

  const compare = () => {
    compared = true;
    show("own:own");
  };
  const arti =
    layer && !still
      ? createArti(layer, createTour({ accepted: () => accepted, compared: () => compared, compare, nextRun }))
      : null;

  const wipe = (before: HTMLElement | null, back: boolean) => {
    const after = stack?.querySelector<HTMLElement>(".shot.is-on");
    if (!stack || !before || !after || before === after) return;
    const timing = { duration: 720, easing: "cubic-bezier(0.65, 0, 0.35, 1)" };
    before.animate(
      [
        { opacity: 1, visibility: "visible" },
        { opacity: 1, visibility: "visible" },
      ],
      timing,
    );
    after.animate([{ opacity: 1 }, { opacity: 1 }], timing);
    const animation = after.animate(
      [{ clipPath: back ? "inset(0 0 0 100%)" : "inset(0 100% 0 0)" }, { clipPath: "inset(0)" }],
      timing,
    );
    arti?.ride(stack, animation, back);
  };

  const paintScene = () => {
    steps.forEach((element, i) => element.classList.toggle("is-on", i === step));
    show(step === 1 && accepted ? "scene:accepted" : `scene:${step}`);
    hotspot?.classList.toggle("is-on", step === 1 && !accepted);
    if (accept) accept.textContent = accepted ? (accept.dataset.undo ?? "") : acceptLabel;
  };
  const decide = () => {
    accepted = !accepted;
    paintScene();
  };
  accept?.addEventListener("click", decide);
  hotspot?.addEventListener("click", decide);

  if (!still) show("own:app");
  for (const button of all('[data-pick^="own:"]')) button.addEventListener("click", () => (compared = true));

  const measure = () => {
    const height = innerHeight;
    const next = Math.max(
      0,
      steps.findLastIndex((element) => element.getBoundingClientRect().top < height * 0.42),
    );
    if (next !== step) {
      const back = next < step;
      const before = step < 0 || still ? null : (stack?.querySelector<HTMLElement>(".shot.is-on") ?? null);
      step = next;
      paintScene();
      wipe(before, back);
    }
    if (flow && !still) {
      const box = flow.getBoundingClientRect();
      const center = (box.top + box.height / 2) / height;
      flow.dataset.step = center > 0.7 ? "1" : center > 0.5 ? "2" : "3";
    }
    const progress = Math.min(1, scrollY / Math.max(1, root.scrollHeight - height));
    const landed = progress > 0.985;
    root.classList.toggle("landed", landed || still);
    arti?.refresh();
  };

  let frame = 0;
  const schedule = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      measure();
    });
  };
  addEventListener("scroll", schedule, { passive: true });
  addEventListener("resize", schedule);
  new ResizeObserver(schedule).observe(document.body);
  guide = schedule;
  measure();
}

function setUpReveal() {
  if (still) return;
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        if (entry.boundingClientRect.top < innerHeight * 0.5) continue;
        entry.target.animate(
          [
            { opacity: 0, transform: "translateY(24px)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: 600, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "backwards" },
        );
      }
    },
    { threshold: 0.04 },
  );
  for (const element of all("[data-reveal]")) observer.observe(element);
}

function setUpCopy() {
  for (const button of all("[data-copy]")) {
    const label = button.getAttribute("aria-label") ?? "";
    const say = (text: string) => {
      button.setAttribute("aria-label", text);
      button.title = text;
    };
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copy ?? "");
        button.classList.add("is-copied");
        say("Copied");
      } catch {
        say("Copy failed");
      }
      setTimeout(() => {
        button.classList.remove("is-copied");
        say(label);
      }, 1600);
    });
  }
}

function setUpMarquee() {
  const marquee = one("[data-marquee]");
  const toggle = one("[data-marquee-toggle]");
  toggle?.addEventListener("click", () => {
    const paused = marquee?.toggleAttribute("data-paused") ?? false;
    toggle.setAttribute("aria-pressed", String(paused));
  });
}

for (const button of all('[data-pick]:not([data-pick^="hero:"])'))
  button.addEventListener("click", () => show(button.dataset.pick ?? ""));
setUpTheme();
setUpMenus();
setUpScroll(setUpHero());
setUpReveal();
setUpCopy();
setUpMarquee();
