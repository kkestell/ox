// report prints the benchmark's results as one table per group of scenarios,
// with each metric's median over the runs, the spread of each table's first
// metric, and the change from a base run's median. It then checks the
// budgets, and returns whether any failed.

// Samples holds each metric's value from every run.
export type Samples = Record<string, number[]>;

export type Results = {
  date: string;
  commit: string;
  machine: string;
  runs: number;
  samples: Record<string, Samples>;
};

// Budget is the most a metric may measure: its median over the runs, or its
// largest value for a count that must stay at zero in every run.
export type Budget = { metric: string; max: number; of?: "median" | "max" };

const headers: Record<string, string> = {
  mainGzipKB: "main gz KB",
  mainKB: "main KB",
  lazyChunks: "lazy chunks",
  lazyGzipKB: "lazy gz KB",
  cssGzipKB: "css gz KB",
  msPerUpdate: "ms/update",
  busy: "busy %",
  scriptPerUpdate: "script",
  layoutPerUpdate: "layout",
  stylePerUpdate: "style",
  updatesPerSecond: "updates/s",
  longTasks: ">50ms",
  longest: "longest",
  frameP50: "frame p50",
  frameP95: "p95",
  frameMax: "max",
  catchUp: "catch-up",
  firstRender: "first render",
  loaded: "loaded",
  loadTask: "load task",
  openLongTasks: "open >50ms",
  openLongest: "longest",
  scrollP50: "scroll p50",
  scrollP95: "p95",
  scrollMax: "max",
  scrollLongTasks: "scroll >50ms",
  scrollLongest: "longest",
  heapMB: "heap MB",
  nodes: "nodes",
};

export const median = (values: number[]) => {
  if (!values.length || values.some((value) => !Number.isFinite(value))) throw new Error("invalid benchmark samples");
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

// spread is half the range of values, as a percentage of their median.
const spread = (values: number[]) => (50 * (Math.max(...values) - Math.min(...values))) / Math.abs(median(values) || 1);

const format = (value: number) =>
  Number.isNaN(value)
    ? "–"
    : Number.isInteger(value)
      ? String(value)
      : Math.abs(value) >= 100
        ? value.toFixed(0)
        : Math.abs(value) >= 10
          ? value.toFixed(1)
          : value.toFixed(2);

function table(rows: string[][]) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length)));
  return rows
    .map((r) => r.map((cell, i) => (i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]))).join("  "))
    .join("\n");
}

export function validateResults(results: Results, base?: Results) {
  for (const [name, samples] of Object.entries(results.samples)) {
    for (const [metric, values] of Object.entries(samples)) {
      if (values.length !== (name === "bundle" ? 1 : results.runs) || values.some((v) => !Number.isFinite(v)))
        throw Error(`invalid samples: ${name} ${metric}`);
    }
  }
  if (base) {
    validateResults(base);
    if (base.machine !== results.machine) throw Error("baseline machine differs");
    for (const [name, samples] of Object.entries(results.samples)) {
      if (!base.samples[name]) continue;
      if (Object.keys(samples).sort().join() !== Object.keys(base.samples[name]).sort().join())
        throw Error(`baseline metrics differ: ${name}`);
    }
  }
}

export function budgetValue(values: number[], of: Budget["of"]) {
  // Validate even max-based metrics, so NaN or JSON null cannot pass.
  const middle = median(values);
  return of === "max" ? Math.max(...values) : middle;
}

export function report(results: Results, budgets: Record<string, Budget[]>, base?: Results) {
  validateResults(results, base);
  // Scenarios that measure the same metrics share a table.
  const groups = new Map<string, string[]>();
  for (const [name, samples] of Object.entries(results.samples)) {
    const group = Object.keys(samples).join();
    groups.set(group, [...(groups.get(group) ?? []), name]);
  }
  console.log(`\n${results.commit} on ${results.machine}, median of ${results.runs} runs`);
  for (const names of groups.values()) {
    const keys = [...new Set(names.flatMap((n) => Object.keys(results.samples[n])))];
    const rows = [["", ...keys.map((k, i) => `${headers[k] ?? k}${i === 0 && results.runs > 1 ? " ±%" : ""}`)]];
    if (base) rows[0].push(`vs ${base.commit}`);
    for (const name of names) {
      const samples = results.samples[name];
      const row = [
        name,
        ...keys.map((k, i) => {
          const values = samples[k];
          if (!values) return "";
          const cell = format(median(values));
          return i === 0 && values.length > 1 ? `${cell} ±${spread(values).toFixed(0)}` : cell;
        }),
      ];
      const was = base?.samples[name]?.[keys[0]];
      if (base) row.push(was ? `${(100 * (median(samples[keys[0]]) / median(was) - 1)).toFixed(0)}%` : "");
      rows.push(row);
    }
    console.log(`\n${table(rows)}`);
  }
  console.log("\nBudgets");
  let failed = false;
  for (const [name, list] of Object.entries(budgets)) {
    const samples = results.samples[name];
    if (!samples) continue;
    for (const { metric, max, of = "median" } of list) {
      const values = samples[metric];
      const value = budgetValue(values, of);
      const ok = value <= max;
      failed ||= !ok;
      console.log(`  ${ok ? "pass" : "FAIL"}  ${name} ${metric} ${format(value)} (budget ${max})`);
    }
  }
  return failed;
}
