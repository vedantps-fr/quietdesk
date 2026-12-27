import { useMemo, useState } from "react";
import { BookOpen, Search } from "lucide-react";
import type { Workspace } from "../engine/types";

export default function PolicyView({ workspace }: { workspace: Workspace }) {
  const [query, setQuery] = useState("");
  const docs = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return workspace.policies;
    return workspace.policies
      .map((doc) => ({
        ...doc,
        sections: doc.sections.filter((s) => `${s.id} ${s.heading} ${s.text}`.toLowerCase().includes(q)),
      }))
      .filter((doc) => doc.sections.length > 0);
  }, [workspace.policies, query]);
  const totalSections = workspace.policies.reduce((n, d) => n + d.sections.length, 0);

  return (
    <section className="panel page-panel handbook-panel">
      <div className="panel-head">
        <div>
          <p className="eyebrow">
            <BookOpen size={13} /> Source of truth
          </p>
          <h2 className="page-title">Policy handbook</h2>
        </div>
        <span className="count-pill">
          {workspace.policies.length} docs &middot; {totalSections} clauses
        </span>
      </div>
      <p className="lede">
        {workspace.name}&rsquo;s support handbook. Every answer Quietdesk gives is grounded in one of these clauses: the Librarian retrieves sections with hybrid search
        (BM25 + embeddings), the Resolver cites the exact ids it relied on, and the Critic refuses any citation that wasn&rsquo;t retrieved in the same run.
      </p>
      <label className="search-box">
        <Search size={15} />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search clauses, e.g. final sale, warranty, $150" aria-label="Search policy handbook" />
      </label>

      {docs.length === 0 && <div className="empty-card">No clauses match &ldquo;{query}&rdquo;.</div>}

      <div className="policy-grid">
        {docs.map((doc) => (
          <article key={doc.id} className="policy-doc">
            <header className="policy-doc-head">
              <span className="mono policy-doc-id">{doc.id}</span>
              <h3>{doc.title}</h3>
            </header>
            <ul className="policy-sections">
              {doc.sections.map((s) => (
                <li key={s.id} className="policy-section">
                  <div className="policy-section-head">
                    <span className="cite-id">{s.id}</span>
                    <b>{s.heading}</b>
                  </div>
                  <p>{s.text}</p>
                </li>
              ))}
            </ul>
          </article>
        ))}
      </div>
    </section>
  );
}
