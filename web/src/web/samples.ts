// A stand-in for what the page shows and urd does not have yet: a draft's
// settings. They live in this page and never reach urd.

import type { Setting } from "./urd";

/**
 * A draft's settings. urd learns an agent's settings only from a session on
 * it, so picks here are not sent.
 */
export const sampleSettings: readonly Setting[] = [
  {
    id: "model",
    name: "Model",
    value: "sample",
    choices: [
      { value: "sample", name: "Sample Model" },
      { value: "sample-mini", name: "Sample Model Mini" },
    ],
  },
  {
    id: "effort",
    name: "Effort",
    value: "medium",
    choices: [
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
    ],
  },
];
