import { trackOrder } from '@/server/commerce';
import { userRoute } from '@/server/http';

export const maxDuration = 60;
const LIFETIME_MS = 50_000;

/**
 * Live tracking over Server-Sent Events. Because status is a function of time, the server knows
 * exactly when the next change happens and sleeps until then: about one database read per change,
 * plus a slow check for cancellations. The browser reconnects by itself when the stream ends.
 */
export const GET = userRoute(async ({ db, userId, params, req }) => {
  let order = await trackOrder(db, userId, params.id);
  const encoder = new TextEncoder();
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => clearTimeout(timer);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: string, data: unknown) => controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      const finish = () => { stop(); try { controller.close(); } catch { /* already closed */ } };
      const next = () => {
        if (order.status === 'DELIVERED' || order.status === 'CANCELLED') { send('done', {}); return finish(); }
        const left = LIFETIME_MS - (Date.now() - started);
        if (left <= 0) return finish();
        const upcoming = order.timeline.find((e) => !e.done);
        const wait = Math.min(Math.max(upcoming ? Date.parse(upcoming.at) - Date.now() + 150 : 10_000, 500), 10_000, left);
        timer = setTimeout(async () => {
          try {
            const fresh = await trackOrder(db, userId, params.id);
            if (fresh.status !== order.status) send('order', fresh);
            else controller.enqueue(encoder.encode(': still here\n\n'));
            order = fresh;
            next();
          } catch { finish(); }
        }, wait);
      };
      req.signal.addEventListener('abort', finish);
      controller.enqueue(encoder.encode('retry: 1500\n\n'));
      send('order', order);
      next();
    },
    cancel: stop,
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' } });
});
