/**
 * Order-status simulator. The status is a pure function of (placed_at, schedule, now), so it needs
 * no cron job or worker, survives restarts, and two readers can never disagree.
 * The schedule is stored on each order: changing the default never rewrites history.
 */
export const STAGES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
export type Stage = (typeof STAGES)[number];
export type OrderStatus = Stage | 'CANCELLED';

/** Seconds spent in each of the first four stages. */
export function parseSchedule(text: string | undefined): number[] {
  const parts = (text ?? '').split(',').map((s) => Number(s.trim()));
  return parts.length === 4 && parts.every((n) => Number.isFinite(n) && n > 0) ? parts : [30, 90, 90, 90];
}

export interface OrderClock {
  placedAt: Date;
  schedule: number[];
  cancelledAt: Date | null;
}
export interface TimelineEntry {
  status: OrderStatus;
  at: string;
  done: boolean;
}

export function statusAt(o: OrderClock, now: Date): OrderStatus {
  if (o.cancelledAt) return 'CANCELLED';
  return STAGES[stageIndex(o, now)]!;
}
function stageIndex(o: OrderClock, at: Date): number {
  let elapsed = (at.getTime() - o.placedAt.getTime()) / 1000;
  let i = 0;
  while (i < o.schedule.length && elapsed >= o.schedule[i]!) elapsed -= o.schedule[i++]!;
  return i;
}
/** Free cancellation ends when the kitchen starts cooking. */
export const canCancel = (o: OrderClock, now: Date) => ['PLACED', 'ACCEPTED'].includes(statusAt(o, now));

export function timeline(o: OrderClock, now: Date): TimelineEntry[] {
  const reached = stageIndex(o, o.cancelledAt ?? now);
  let t = o.placedAt.getTime();
  const all = STAGES.map((status, i) => {
    if (i > 0) t += o.schedule[i - 1]! * 1000;
    return { status: status as OrderStatus, at: new Date(t).toISOString(), done: i <= reached };
  });
  if (!o.cancelledAt) return all;
  return [...all.filter((e) => e.done), { status: 'CANCELLED', at: o.cancelledAt.toISOString(), done: true }];
}
