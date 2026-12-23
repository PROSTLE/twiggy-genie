'use client';

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="door">
      <div>
        <h1>That page didn&apos;t load</h1>
        <p className="lead">Nothing was ordered or changed. The kitchen computer may just be waking up.</p>
        <button className="btn solid" onClick={reset}>Try again</button>
      </div>
    </main>
  );
}
