// Spinner is the indeterminate progress indicator, ProgressView in Ox.app,
// named by its label.
export function Spinner(props: { label: string }) {
  return (
    <span class="progress" role="progressbar" aria-label={props.label}>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        aria-hidden="true"
      >
        <line x1="12" y1="2" x2="12" y2="6" />
        <line x1="19.1" y1="4.9" x2="16.2" y2="7.8" />
        <line x1="22" y1="12" x2="18" y2="12" />
        <line x1="19.1" y1="19.1" x2="16.2" y2="16.2" />
        <line x1="12" y1="22" x2="12" y2="18" />
        <line x1="4.9" y1="19.1" x2="7.8" y2="16.2" />
        <line x1="2" y1="12" x2="6" y2="12" />
        <line x1="4.9" y1="4.9" x2="7.8" y2="7.8" />
      </svg>
    </span>
  );
}
