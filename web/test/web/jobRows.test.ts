import { expect, test } from "bun:test";
import type { JobInfo } from "../../src/shared/oxd";
import { jobDetails } from "../../src/web/jobRows";

// Local, as the page shows it.
const at = (hour: number, minute: number) =>
  new Date(2026, 11, 28, hour, minute).getTime();

const job: JobInfo = {
  id: 1,
  description: "Watch the log",
  command: "check",
  directory: "/work/app",
  schedule: "*/5 * * * *",
  next: at(14, 5),
  running: null,
  last: null,
};

const shown = (time: number) =>
  new Date(time).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

test("a job tells when it runs next and how it last went", () => {
  const next = `Next run ${shown(at(14, 5))}`;
  expect(jobDetails(job, null)).toEqual(["*/5 * * * *", next, "No run yet"]);
  const last = { at: at(14, 0), exit: { code: 1 } };
  const ran = `Last run ${shown(at(14, 0))} · Exit 1`;
  expect(jobDetails({ ...job, last }, null)[2]).toBe(ran);
  const under = { ...job, last, running: at(14, 5) };
  expect(jobDetails(under, null)[2]).toBe("Running now");
});

test("a job on hold tells why instead of when it runs next", () => {
  expect(jobDetails(job, "stopped")[1]).toBe("On hold until you send a prompt");
  expect(jobDetails(job, "archived")[1]).toBe("On hold while archived");
});
