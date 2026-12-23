/** A refusal the caller (person or model) can understand and act on. Not a crash. */
export class Refusal extends Error {
  constructor(
    readonly code: RefusalCode,
    message: string,
    readonly details: Record<string, string | number | boolean | string[]> = {},
  ) {
    super(message);
  }
}
export type RefusalCode =
  | 'DISH_NOT_FOUND' | 'RESTAURANT_NOT_FOUND' | 'ORDER_NOT_FOUND' | 'INVALID_QUANTITY'
  | 'DIET_BLOCKED' | 'ALLERGEN_BLOCKED' | 'RESTAURANT_CLOSED' | 'CART_RESTAURANT_MISMATCH' | 'OUTSIDE_DELIVERY_AREA'
  | 'CART_EMPTY' | 'OVER_LIMIT' | 'TOO_SLOW' | 'ALLERGY_UNCLEAR'
  | 'CONFIRMATION_NOT_FOUND' | 'CONFIRMATION_EXPIRED' | 'CONFIRMATION_ALREADY_USED'
  | 'CART_CHANGED' | 'PROFILE_CHANGED' | 'PRICE_CHANGED'
  | 'EXTRA_CONFIRMATION_REQUIRED' | 'TOO_LATE_TO_CANCEL'
  | 'INVALID_INPUT' | 'RATE_LIMITED' | 'UNAUTHORIZED';
