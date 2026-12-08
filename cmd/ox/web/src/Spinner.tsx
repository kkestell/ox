import loader from "lucide-static/icons/loader.svg?raw";

// Spinner is the indeterminate progress indicator, ProgressView in Ox.app,
// named by its label.
export function Spinner(props: { label: string }) {
  return <span class="progress" role="progressbar" aria-label={props.label} innerHTML={loader} />;
}
