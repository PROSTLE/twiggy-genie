'use client';
import { useState, type FormEvent } from 'react';
import { api } from './api';
import { ProfileFields, readProfile } from './profile-fields';

const PEOPLE = [
  { label: 'Asha in Bengaluru', about: 'Vegetarian, allergic to peanuts, usually spends ₹500', profile: { name: 'Asha', diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 } },
  { label: 'Rehan in Chennai', about: 'Eats everything except shellfish', profile: { name: 'Rehan', diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai', budget: 800 } },
  { label: 'Dhruvi in Mumbai', about: 'Jain, avoids gluten', profile: { name: 'Dhruvi', diet: 'jain', allergens: ['gluten'], city: 'Mumbai', budget: 600 } },
];

export function Door({ cities }: { cities: string[] }) {
  const [mode, setMode] = useState<'signup' | 'login'>('signup');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const enter = async (path: string, body: unknown) => {
    setBusy(true);
    setError('');
    try {
      await api(path, 'POST', body);
      location.assign('/');
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const login = { email: f.get('email'), password: f.get('password') };
    void enter(`/api/auth/${mode}`, mode === 'login' ? login : { ...login, ...readProfile(e.currentTarget) });
  };
  return (
    <main className="door">
      <header className="wordmark">Twiggy Genie</header>
      <section>
        <h1>Say what you feel like eating</h1>
        <p className="lead">Genie finds it, checks it against your diet and allergies, and writes up the bill. Nothing is ordered until you say yes.</p>
        <h2 id="try" style={{ marginBottom: '0.7rem' }}>Try it as someone</h2>
        <div className="people" role="group" aria-labelledby="try">
          {PEOPLE.map((p) => (
            <button key={p.label} className="person" disabled={busy} onClick={() => enter('/api/auth/guest', p.profile)}>
              <strong>{p.label}</strong><small>{p.about}</small><span>Start</span>
            </button>
          ))}
        </div>
        <p className="hint" style={{ marginTop: '0.8rem' }}>No account needed. This is a demo: no real food, no payment.</p>
      </section>
      <section className="account" aria-label="Your account">
        <div className="tabs">
          <button aria-pressed={mode === 'signup'} onClick={() => { setMode('signup'); setError(''); }}>Create an account</button>
          <button aria-pressed={mode === 'login'} onClick={() => { setMode('login'); setError(''); }}>Log in</button>
        </div>
        <form className="form" onSubmit={submit}>
          <label className="field"><span>Email</span><input className="input" name="email" type="email" autoComplete="email" required /></label>
          <label className="field"><span>Password</span><input className="input" name="password" type="password" minLength={mode === 'signup' ? 12 : 1} maxLength={128} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} required />{mode === 'signup' && <small>At least 12 characters. A short sentence works well.</small>}</label>
          {mode === 'signup' && <ProfileFields cities={cities} />}
          {error && <p className="error" role="alert">{error}</p>}
          <button className="btn solid" disabled={busy}>{busy ? 'One moment…' : mode === 'signup' ? 'Create account' : 'Log in'}</button>
        </form>
      </section>
    </main>
  );
}
