export type VegType = 'veg' | 'egg' | 'nonveg';
export type Diet = 'veg' | 'eggetarian' | 'jain' | 'nonveg';

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  /** Written by the restaurant. UNTRUSTED: some contain prompt injections. Never leaves the server. */
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface Point {
  lat: number;
  lng: number;
}

/** What one person may eat. Built from the saved profile plus anything they add in chat. */
export interface Eligibility {
  diet: Diet;
  /** Canonical allergen tags, e.g. "peanut". */
  allergens: string[];
  /** Words we could not map to a known allergen, e.g. "jackfruit". */
  otherAllergies: string[];
  /** Chat can narrow a diet ("veg only today"), never widen it. */
  vegOnly?: boolean;
}
