import type { Spot } from "./arti";

type Stop = Omit<Spot, "element"> & { on: string };

interface Actions {
  accepted: () => boolean;
  compared: () => boolean;
  compare: () => void;
  nextRun: () => void;
}

const drawn: Record<string, Pick<Stop, "at" | "line">[]> = {
  design: [
    { at: [50, 40] },
    { at: [61, 46] },
    { at: [41, 60] },
    { at: [52, 9], line: "Three screens. [Move anything] you want" },
  ],
  doc: [
    { at: [50, 40] },
    { at: [76, 38] },
    { at: [72, 45] },
    { at: [76, 15], line: "Your Doc is ready. [Edit it] with me" },
  ],
};

const scenes: Pick<Stop, "at" | "line">[] = [
  { at: [87.6, 53.6], line: "Comment on [any spot] of the Page" },
  { at: [77, 48], line: "I suggested this. [You decide]" },
  { at: [62, 79.5], line: "Move these, or ask me for [another option]" },
  { at: [36, 38], line: "Comment on [this slide] and I edit it" },
];

const path = ["I publish what I make", "It lands in [your library]", "You choose [who opens it]"];

const audiences: Record<string, string> = {
  "share:me": "Now [only you] can open it",
  "share:colleague": "[Your colleague] can read it",
  "share:link": "I cannot share. [Only you] set this",
};

export function createTour(actions: Actions) {
  const one = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);

  const hero = (): Stop | null => {
    const { run = "design", stage = "0", next } = one("[data-hero]")?.dataset ?? {};
    if (next !== undefined)
      return { id: "hero:next", on: '[data-pick="hero:doc"]', at: [60, 60], click: actions.nextRun };
    if (stage === "0") return { id: `hero:${run}:ask`, on: ".ask.is-on [data-typed]", at: [100, 90] };
    const spot = drawn[run]?.[Number(stage)];
    return spot ? { id: `hero:${run}:${stage}`, on: "[data-hero] > .stack", ...spot } : null;
  };

  const work = (): Stop | null => {
    const step = [...document.querySelectorAll("[data-step]")].findIndex((element) =>
      element.classList.contains("is-on"),
    );
    const spot = scenes[step];
    if (!spot) return null;
    const accepted = step === 1 && actions.accepted();
    return {
      id: `work:${step}:${accepted}`,
      on: ".stick .stack",
      ...spot,
      ...(accepted ? { at: [50, 52] as const, line: "Accepted. The Doc [has the new text]" } : {}),
    };
  };

  const how = (): Stop => {
    const step = one("[data-flow]")?.dataset.step ?? "1";
    return { id: `how:${step}`, on: `.lit[data-lit="${step}"]`, at: [62, 62], line: path[Number(step) - 1] };
  };

  const share = (): Stop => {
    const picked = one('[data-pick^="share:"][aria-pressed="true"]')?.dataset.pick ?? "share:link";
    return { id: picked, on: ".dialogs", at: [92, 24], line: audiences[picked] };
  };

  const uses = (): Stop => {
    const cards = [...document.querySelectorAll(".use")];
    const tops = cards.map((card) => Math.round(card.getBoundingClientRect().top));
    const last = tops.findLastIndex((top) => top < innerHeight * 0.5);
    const index = tops.findIndex((top) => Math.abs(top - (tops[Math.max(0, last)] ?? 0)) < 40);
    return {
      id: `uses:${index}`,
      on: `#${cards[index]?.id} [data-copy]`,
      at: [60, 64],
      line: index === 0 ? "[Copy this] and ask me" : undefined,
    };
  };

  const stops: [string, () => Stop | null][] = [
    [".hero", hero],
    ["#work", work],
    ["#how", how],
    [
      "#own",
      () =>
        actions.compared()
          ? { id: "own:done", on: '[data-pick="own:own"]', at: [74, 74], line: "Here, [you decide]" }
          : { id: "own:click", on: '[data-pick="own:own"]', at: [74, 74], click: actions.compare },
    ],
    [
      "#infrastructure",
      () => ({
        id: "infrastructure",
        on: "#infrastructure .core",
        at: [36, 90],
        line: "I publish here, on [your server]",
      }),
    ],
    [
      "#agents",
      () => ({
        id: "agents",
        on: ".commands [data-copy]",
        at: [60, 64],
        line: "Run this, then [approve me] in the browser",
      }),
    ],
    ["#share", share],
    ["#company", () => ({ id: "company", on: ".panel.agents svg", at: [56, 56], line: "I reach only [what you own]" })],
    ["#uses", uses],
    ["#questions", () => null],
    ["#start", () => ({ id: "start", on: ".start .btn", at: [84, 70], line: "Install it, then [connect me]" })],
    [".foot", () => ({ id: "foot", on: ".foot .wordmark circle", at: [50, 50] })],
  ];

  return (): Spot | null => {
    const reached = stops.findLastIndex(([section]) => {
      const element = one(section);
      return element !== null && element.getBoundingClientRect().top < innerHeight * 0.5;
    });
    if (reached > stops.findIndex(([section]) => section === "#own") && !actions.compared()) actions.compare();
    const stop = stops[Math.max(0, reached)]?.[1]();
    const element = stop && document.querySelector(stop.on);
    if (!element) return null;
    const { on: _, ...spot } = stop;
    if (innerWidth <= 760 && element.matches(".stack")) delete spot.line;
    const ground = element.closest(".band, .bar") ? "dark" : element.closest(".panels") ? "light" : undefined;
    return { ...spot, element, ground };
  };
}
