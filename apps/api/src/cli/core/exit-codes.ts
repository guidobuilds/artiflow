export const EXIT = {
  ok: 0,
  refused: 1,
  usage: 2,
  config: 3,
  unavailable: 4,
  notConfirmed: 5,
  stepFailed: 6,
} as const;

export type NonZeroExit = Exclude<(typeof EXIT)[keyof typeof EXIT], 0>;
