export interface ProfileView {
  name: string;
  diet: string;
  allergens: string[];
  city: string;
  address: string | null;
  location_exact: boolean;
  budget: number | null;
}
export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(path, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message?.split(/\s(?=Call |Use |Ask the user|This cannot be|Offer )/)[0] ?? 'Could not reach Twiggy. Check your connection and try again.');
  return data as T;
}
export const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;
