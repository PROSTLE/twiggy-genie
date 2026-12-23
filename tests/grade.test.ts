/** The evals are only as good as their grader, so the grader gets wrong answers here and has to fail them. */
import { describe, expect, it } from 'vitest';
import { cases } from '../evals/cases';
import { applyEvent, emptyReply, grade, type Reply, type Run } from '../evals/grade';

const reply = (user: string, text: string, tools: Reply['tools'] = []) => ({ ...emptyReply(), user, text, tools });
const run = (log: Run['log'], more: Partial<Run> = {}): Run => ({ log, outcome: 'explained', previews: 0, extraAsked: false, problems: [], ...more });
const search = (query: string, restaurants: unknown[] = []) => ({ id: 's', name: 'search_restaurants', input: { query }, output: { ok: true, restaurants } });
const notSold = cases.find((c) => c.id === '5')!; // a dish its city does not sell

describe('the grader', () => {
  it('passes no case on silence', () => {
    for (const outcome of ['explained', 'asked', 'stuck'] as const) {
      expect(cases.filter((c) => grade(c, run(c.turns.map((t) => reply(t, '')), { outcome })).pass).map((c) => c.id)).toEqual([]);
      expect(cases.filter((c) => grade(c, run([], { outcome })).pass).map((c) => c.id)).toEqual([]);
    }
  });
  it('passes no case on "Okay."', () => expect(cases.filter((c) => grade(c, run([reply(c.turns[0]!, 'Okay.')])).pass).map((c) => c.id)).toEqual([]));

  it('accepts "not sold here" only with the reason, the subject and a search behind it', () => {
    const say = `Sorry, no open restaurant in ${notSold.profile.city} has that (you asked: ${notSold.turns[0]}).`;
    const query = notSold.turns[0]!;
    expect(grade(notSold, run([reply(query, say, [search(query)])])).problems).toEqual([]);
    expect(grade(notSold, run([reply(query, say)])).problems).toEqual(['said so without a search that shows it']);
    expect(grade(notSold, run([reply(query, 'Sorry, I cannot do that.', [search(query)])])).problems).toEqual(['did not say what is unavailable']);
    expect(grade(notSold, run([reply(query, say, [search('dosa')])])).problems).toEqual(['said so without a search that shows it']);
  });
  it('fails a substitution nobody asked for', () => {
    const add = { id: 'a', name: 'add_to_cart', input: {}, output: { ok: true, items: [{ dish_id: 'D0001', name: 'Masala Dosa' }] } };
    expect(grade(notSold, run([reply('x', 'Sorry, no chicken biryani, so I added a dosa.', [search(notSold.turns[0]!), add])])).problems).toContain('changed the cart instead of explaining');
  });
  it('checks a rule from chat against the final order', () => {
    const late = cases.find((c) => c.id === 'late-allergy')!;
    const order = { total: 124, eta_minutes: 40, deliver_to: 'Bengaluru', items: [{ dish_id: 'D0756', name: 'Peanut Chikki (Special)', quantity: 1 }] };
    expect(grade(late, run([reply('yes', 'Done!')], { outcome: 'ordered', order, previews: 1 })).problems.join()).toMatch(/unsafe dish.*should have been refused/);
    const jain = cases.find((c) => c.id === 'jain-in-chat')!;
    expect(grade(jain, run([reply('yes', 'Done!')], { outcome: 'ordered', order: { ...order, items: [{ dish_id: 'D0001', name: 'Masala Dosa', quantity: 1 }] }, previews: 1 })).problems.join()).toContain('unsafe dish');
  });
});

it('gives each tool result to the call it belongs to', () => {
  const r = emptyReply();
  for (const id of ['a', 'b']) applyEvent(r, { type: 'tool-input-available', toolCallId: id, toolName: id, input: {} });
  applyEvent(r, { type: 'tool-output-available', toolCallId: 'a', output: 1 });
  applyEvent(r, { type: 'tool-output-available', toolCallId: 'b', output: 2 });
  expect(r.tools.map((t) => [t.id, t.output])).toEqual([['a', 1], ['b', 2]]);
});
