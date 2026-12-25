import Wall from "./Wall";

/**
 * Loading screen: the Glasshouse wall of panes with a single light on, moving from pane to pane.
 * Pure CSS, so it paints before any data arrives. `label` is announced to screen readers but never drawn.
 */
export default function JaaliLoader({ label = "Opening your workspace" }: { label?: string }) {
  return (
    <div className="jl" role="status" aria-live="polite">
      <Wall />
      <span className="sr-only">{label}</span>
    </div>
  );
}
