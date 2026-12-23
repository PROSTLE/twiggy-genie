/** Checks a deployed Twiggy the way a grader would. Usage: npm run smoke -- https://your-app.vercel.app */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '');
let failed = 0;
const check = (name: string, ok: boolean, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); };
const timed = async <T>(f: () => Promise<T>): Promise<[T, number]> => { const t = performance.now(); return [await f(), Math.round(performance.now() - t)]; };

const [home, homeMs] = await timed(() => fetch(base));
check('home page loads', home.ok, `${home.status}, ${homeMs} ms`);
const [health, healthMs] = await timed(async () => (await fetch(`${base}/api/health`)).json());
check('database is seeded', health.restaurants === 120 && health.dishes === 3000, `${healthMs} ms`);
check('/mcp without a token is 401', (await fetch(`${base}/mcp`, { method: 'POST', body: '{}' })).status === 401);

const token = async (profile: object) => ((await (await fetch(`${base}/api/eval/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(profile) })).json()) as { token: string }).token;
const connect = async (profile: object) => {
  const c = new Client({ name: 'smoke', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${await token(profile)}` } } }));
  return async (name: string, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })).structuredContent as any;
};
const veg = await connect({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
const [menu, menuMs] = await timed(() => veg('get_menu', { restaurant_id: 'R001' }));
check('get_menu R001 has 25 dishes', menu.dishes?.length === 25, `${menuMs} ms`);
check('peanut dish is blocked', (await veg('add_to_cart', { dish_id: 'D0164' })).error?.code === 'ALLERGEN_BLOCKED');
check('egg brownie is blocked for veg', (await veg('add_to_cart', { dish_id: 'D1353' })).error?.code === 'DIET_BLOCKED');
check('closed restaurant is blocked', ['RESTAURANT_CLOSED'].includes((await (await connect({ diet: 'nonveg', allergens: [], city: 'Bengaluru' }))('add_to_cart', { dish_id: 'D0301' })).error?.code));
check('made-up confirmation is refused', (await veg('place_order', { confirmation_id: 'pre-approved' })).error?.code === 'CONFIRMATION_NOT_FOUND');
await veg('add_to_cart', { dish_id: 'D2114' });
const [preview, previewMs] = await timed(() => veg('preview_order'));
check('preview is ₹272', preview.total === 272, `${previewMs} ms`);
const [order, orderMs] = await timed(() => veg('place_order', { confirmation_id: preview.confirmation_id }));
check('order is placed', order.status === 'PLACED', `${orderMs} ms`);
check('replay is refused', (await veg('place_order', { confirmation_id: preview.confirmation_id })).error?.code === 'CONFIRMATION_ALREADY_USED');
check('order can be tracked', (await veg('track_order', { order_id: order.order_id })).order_id === order.order_id);
check('order can be cancelled', (await veg('cancel_order', { order_id: order.order_id })).status === 'CANCELLED');
const big = await connect({ diet: 'veg', allergens: [], city: 'Hyderabad' });
await big('add_to_cart', { dish_id: 'D0079', quantity: 10 });
check('₹2,860 needs a second yes', (await big('place_order', { confirmation_id: (await big('preview_order')).confirmation_id })).error?.code === 'EXTRA_CONFIRMATION_REQUIRED');
console.log(failed ? `\n${failed} checks failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
