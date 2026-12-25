/** The wall of panes with one light on: sign-in and loading. */
export default function Wall() {
  return (
    <div className="gh-wall" aria-hidden="true">
      {Array.from({ length: 12 }, (_, i) => <b key={i} />)}
      <i />
    </div>
  );
}
