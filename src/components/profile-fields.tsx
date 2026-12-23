'use client';
import { useState } from 'react';
import type { ProfileView } from './api';

export const DIETS = [['veg', 'Veg'], ['eggetarian', 'Veg + egg'], ['jain', 'Jain'], ['nonveg', 'Non-veg']] as const;
const ALLERGENS = [['peanut', 'Peanut'], ['tree_nut', 'Tree nuts'], ['dairy', 'Dairy'], ['gluten', 'Gluten'], ['soy', 'Soy'], ['egg', 'Egg'], ['shellfish', 'Shellfish'], ['fish', 'Fish']] as const;
const KNOWN = new Set<string>(ALLERGENS.map(([v]) => v));

/** Shared by sign-up and "edit profile". Uncontrolled inputs, read with readProfile() on submit. */
export function ProfileFields({ cities, value }: { cities: string[]; value?: ProfileView }) {
  const [place, setPlace] = useState<{ lat: number; lng: number } | null>(null);
  const [note, setNote] = useState('');
  const locate = () => {
    if (!navigator.geolocation) return setNote('This browser cannot share a location. We will use the city centre.');
    setNote('Finding you…');
    navigator.geolocation.getCurrentPosition(
      (p) => { setPlace({ lat: p.coords.latitude, lng: p.coords.longitude }); setNote('Location added. Delivery times will be accurate.'); },
      () => setNote('Location was not shared. We will use the city centre.'),
      { timeout: 10_000, maximumAge: 600_000 },
    );
  };
  return (
    <>
      <label className="field"><span>Name</span><input className="input" name="name" autoComplete="given-name" maxLength={60} required defaultValue={value?.name} /></label>
      <fieldset className="field">
        <legend>What do you eat?</legend>
        <div className="picks">{DIETS.map(([v, l]) => <label key={v} className="pick"><input type="radio" name="diet" value={v} defaultChecked={(value?.diet ?? 'veg') === v} /><span>{l}</span></label>)}</div>
      </fieldset>
      <fieldset className="field">
        <legend>Any allergies?</legend>
        <div className="picks">{ALLERGENS.map(([v, l]) => <label key={v} className="pick"><input type="checkbox" name="allergens" value={v} defaultChecked={value?.allergens.includes(v)} /><span>{l}</span></label>)}</div>
        <input className="input" name="other" aria-label="Other allergies, separated by commas" placeholder="Anything else, e.g. sesame" maxLength={120} defaultValue={value?.allergens.filter((a) => !KNOWN.has(a)).join(', ')} />
      </fieldset>
      <label className="field"><span>City</span><select className="input" name="city" defaultValue={value?.city ?? 'Bengaluru'}>{cities.map((c) => <option key={c}>{c}</option>)}</select></label>
      <div className="field">
        <label className="field"><span>Delivery address</span><input className="input" name="address" autoComplete="street-address" maxLength={200} defaultValue={value?.address ?? ''} placeholder="Flat, street, area" /></label>
        <small role="status">{note || (value?.location_exact ? 'Using your saved location for delivery times.' : 'Delivery times are measured from the city centre until you share your location.')}</small>
        <button type="button" className="link" style={{ justifySelf: 'start' }} onClick={locate}>Use my location</button>
        {place && <><input type="hidden" name="lat" value={place.lat} /><input type="hidden" name="lng" value={place.lng} /></>}
      </div>
      <label className="field"><span>Usual budget per order, in rupees</span><input className="input" name="budget" type="number" inputMode="numeric" min={1} max={1000000} defaultValue={value?.budget ?? 500} /><small>Genie asks twice before going over it.</small></label>
    </>
  );
}
export function readProfile(form: HTMLFormElement) {
  const f = new FormData(form);
  const other = String(f.get('other') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    name: f.get('name'), diet: f.get('diet'), allergens: [...f.getAll('allergens').map(String), ...other], city: f.get('city'), address: f.get('address'), budget: f.get('budget'),
    ...(f.get('lat') ? { lat: Number(f.get('lat')), lng: Number(f.get('lng')) } : {}),
  };
}
