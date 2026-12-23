/** What a list should have on it, and what is there already. */
export default function Checklist({ title, lines }: { title: string; lines: { id: number; name: string; done: boolean; text: string }[] }) {
  return (
    <section className="checklist" aria-label={title}>
      <h2>{title}</h2>
      <ul>
        {lines.map((l) => (
          <li key={l.id} className={l.done ? 'done' : undefined}>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9.5" strokeWidth="1.5" />{l.done && <path d="M7.5 12.5l3 3 6-6.5" />}</svg>
            <span>{l.name}</span>
            <b>{l.text}</b>
          </li>
        ))}
      </ul>
    </section>
  );
}
