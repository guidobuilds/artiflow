export type LayoutBox = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };

export type LayoutReservation = {
  readonly id: string;
  readonly label: string;
  readonly state: string;
  readonly placement?: LayoutBox & { readonly pageId?: string };
};

export type LayoutFrame = LayoutBox & { readonly id: string; readonly page?: string };

export type ReservationBox = LayoutBox & {
  readonly id: string;
  readonly label: string;
  readonly placed: boolean;
};

export const RESERVATION_DEFAULT_SIZE = { w: 1280, h: 800 } as const;
export const RESERVATION_GAP = 120;

const SLOT_LIMIT = 400;

const overlaps = (left: LayoutBox, right: LayoutBox): boolean =>
  left.x < right.x + right.w && right.x < left.x + left.w && left.y < right.y + right.h && right.y < left.y + left.h;

const boxOf = (value: LayoutBox): LayoutBox => ({ x: value.x, y: value.y, w: value.w, h: value.h });

const usable = (box: LayoutBox | undefined): box is LayoutBox =>
  box !== undefined && [box.x, box.y, box.w, box.h].every(Number.isFinite) && box.w > 0 && box.h > 0;

export function reservationPageOf(reservation: LayoutReservation, pageIds: readonly string[]): string | null {
  return reservation.placement?.pageId ?? pageIds[0] ?? null;
}

export function reservationBoxesOf(input: {
  readonly reservations: readonly LayoutReservation[];
  readonly frames: readonly LayoutFrame[];
  readonly pageIds: readonly string[];
  readonly pageId: string | null;
  readonly arriving?: ReadonlySet<string>;
}): ReservationBox[] {
  const { frames, pageIds, pageId } = input;
  const firstPage = pageIds[0] ?? null;
  const onPage = (page: string | null): boolean => pageId === null || page === null || page === pageId;
  const reservations = input.reservations.filter((entry) => onPage(reservationPageOf(entry, pageIds)));
  const pageFrames = frames.filter((frame) => onPage(frame.page ?? firstPage));
  const present = new Set(frames.map((frame) => frame.id));
  const placed = reservations.flatMap((entry) => (usable(entry.placement) ? [boxOf(entry.placement)] : []));
  const loose = reservations.filter((entry) => !usable(entry.placement));
  const anchor = placed[0];
  const size = anchor === undefined ? RESERVATION_DEFAULT_SIZE : { w: anchor.w, h: anchor.h };
  const start = anchor === undefined ? { x: 0, y: 0 } : { x: anchor.x + anchor.w + RESERVATION_GAP, y: anchor.y };
  const slotAt = (index: number): LayoutBox => ({
    x: start.x + index * (size.w + RESERVATION_GAP),
    y: start.y,
    w: size.w,
    h: size.h,
  });
  const taken = new Set<number>();
  const slots = new Map<string, LayoutBox>();
  loose.forEach((entry, position) => {
    const obstacles = [...placed, ...pageFrames.filter((frame) => frame.id !== entry.id)];
    const free = (index: number): boolean =>
      !taken.has(index) && !obstacles.some((box) => overlaps(slotAt(index), box));
    let index = position;
    if (!free(index)) {
      index = loose.length;
      while (index < SLOT_LIMIT && !free(index)) index += 1;
    }
    taken.add(index);
    slots.set(entry.id, slotAt(index));
  });
  return reservations.flatMap((entry) => {
    if (present.has(entry.id)) return [];
    if (entry.state !== "pending" && !(entry.state === "completed" && input.arriving?.has(entry.id) === true))
      return [];
    const at = usable(entry.placement) ? boxOf(entry.placement) : slots.get(entry.id);
    return at === undefined ? [] : [{ id: entry.id, label: entry.label, ...at, placed: usable(entry.placement) }];
  });
}
