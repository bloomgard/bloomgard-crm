import type { ReactNode } from "react";

/**
 * The top of every screen: the glass toolbar (controls left, Docs and actions right), then the title built
 * like the wordmark, a bold subject with a full stop and the rest in moss.
 */
export default function PageHead({ title, rest, left, docs, children }: {
  title: string; rest?: ReactNode; left?: ReactNode; docs?: ReactNode; children?: ReactNode;
}) {
  return (
    <>
      <div className="gh-bar">
        {left}
        <span className="gh-bar__gap" />
        {docs}
        {children}
      </div>
      <header className="gh-title"><h2>{title}</h2>{rest ? <> <p>{rest}</p></> : null}</header>
    </>
  );
}
