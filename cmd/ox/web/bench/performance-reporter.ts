import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FullConfig, FullResult, Reporter, TestCase, TestResult } from "@playwright/test/reporter";
import { type Measurement, matrix } from "./report.ts";

export default class PerformanceReporter implements Reporter {
  private samples: Measurement[] = [];
  private directory = "";
  onBegin(config: FullConfig) {
    this.directory = config.projects[0].outputDir;
  }
  onTestEnd(_test: TestCase, result: TestResult) {
    const evidence = result.attachments.find((file) => file.name === "measurement");
    if (result.status === "passed" && evidence?.body) this.samples.push(JSON.parse(evidence.body.toString()));
  }
  async onEnd(result: FullResult) {
    const rows = matrix(this.samples);
    mkdirSync(this.directory, { recursive: true });
    writeFileSync(join(this.directory, "matrix.json"), JSON.stringify(rows, null, 2));
    console.table(
      rows.map(({ engine, scenario, median, limit, verdict }) => ({
        browser: engine,
        scenario,
        statistic:
          engine === "chromium"
            ? scenario === "scroll"
              ? "CPU / step"
              : scenario === "stream"
                ? "CPU / fragment"
                : "activation CPU"
            : scenario === "scroll" || scenario === "stream"
              ? "frame p95"
              : "activation to content",
        "median (ms)": median,
        "limit (ms)": limit,
        "over limit (ms)": median !== null && limit !== undefined ? Math.max(0, median - limit) : null,
        verdict,
      })),
    );
    return {
      status:
        result.status === "passed" && rows.some((r) => r.verdict !== "PASS") ? ("failed" as const) : result.status,
    };
  }
}
