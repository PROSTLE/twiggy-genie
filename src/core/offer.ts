/**
 * The dishes a search offers, in order. The cards on the screen, the sentence in the reply, the list
 * the model reads and the meaning of "the second one" all come from this one function, so they
 * cannot disagree about which dish is second.
 */
export const MAX_OFFERS = 4;
/** `out` is a search result as the MCP tool returns it. */
export function offersIn(out: Record<string, any>): { dish: any; restaurant: any }[] {
  const matches = Boolean(out.restaurants?.length);
  const from: any[] = (matches ? out.restaurants : out.alternatives) ?? [];
  const rows = from.flatMap((restaurant) => restaurant.matching_dishes.slice(0, from.length > 1 ? 1 : 3).map((dish: any) => ({ dish, restaurant })));
  // Two alternatives with the same name are one choice. Two places that sell the dish they asked for are two.
  const seen = new Set<string>();
  return rows.filter(({ dish }) => matches || !(seen.has(dish.name) || !seen.add(dish.name))).slice(0, MAX_OFFERS);
}
