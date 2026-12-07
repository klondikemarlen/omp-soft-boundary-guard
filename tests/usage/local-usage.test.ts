import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { recordUsage, usageReport, type UsageFeature } from "../../usage/local-usage.ts";

const originalStateHome = process.env.XDG_STATE_HOME;
const originalOptIn = process.env.OMP_SOFT_BOUNDARY_USAGE;
let stateHome: string;
let storageDirectory: string;
let databasePath: string;

beforeEach(() => {
  stateHome = mkdtempSync(join(tmpdir(), "omp-usage-test-"));
  storageDirectory = join(stateHome, "omp-soft-boundary-guard");
  databasePath = join(storageDirectory, "usage.sqlite");
  process.env.XDG_STATE_HOME = stateHome;
});

afterEach(() => {
  if (originalStateHome === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = originalStateHome;
  if (originalOptIn === undefined) delete process.env.OMP_SOFT_BOUNDARY_USAGE;
  else process.env.OMP_SOFT_BOUNDARY_USAGE = originalOptIn;

  setSystemTime();
  rmSync(stateHome, { recursive: true, force: true });
});

test("when the opt-in value is not exactly 1, recording leaves local storage untouched", () => {
  // Arrange
  process.env.OMP_SOFT_BOUNDARY_USAGE = "true";

  // Act
  recordUsage("git push");

  // Assert
  expect(readdirSync(stateHome)).toEqual([]);
});

test("when local usage was never recorded, the report says there are no observations", () => {
  // Arrange
  mkdirSync(storageDirectory, { mode: 0o700 });

  // Act
  const report = usageReport();

  // Assert
  expect(report).toBe("No local usage observations.");
});

test("when an opted-in user reports before recording, the report does not create storage", () => {
  // Arrange
  process.env.OMP_SOFT_BOUNDARY_USAGE = "1";

  // Act
  usageReport();

  // Assert
  expect(readdirSync(stateHome)).toEqual([]);
});

test("when recording creates storage, the directory and database are owner-only", () => {
  // Arrange
  process.env.OMP_SOFT_BOUNDARY_USAGE = "1";

  // Act
  recordUsage("git push");

  // Assert
  const directoryMode = statSync(storageDirectory).mode & 0o777;
  const databaseMode = statSync(databasePath).mode & 0o777;
  expect({ directoryMode, databaseMode }).toEqual({
    directoryMode: 0o700,
    databaseMode: 0o600,
  });
});

test("when recording receives a non-feature string, only the known monthly aggregate is persisted", () => {
  // Arrange
  setSystemTime(new Date("2030-01-15T00:00:00Z"));
  process.env.OMP_SOFT_BOUNDARY_USAGE = "1";
  const unclassifiedPayload = "gh issue create --repo someone/private --title secret";

  // Act
  recordUsage("git push");
  recordUsage(unclassifiedPayload as UsageFeature);

  // Assert
  const database = new Database(databasePath, { readonly: true });
  try {
    expect(database.query("SELECT * FROM usage_counts").all()).toEqual([
      {
        month: "2030-01",
        feature: "git push",
        count: 1,
      },
    ]);
  } finally {
    database.close();
  }
});

test("when one session crosses a UTC month boundary, the report separates measured months and includes their zero buckets", () => {
  // Arrange
  process.env.OMP_SOFT_BOUNDARY_USAGE = "1";
  const january = new Date("2030-01-31T18:59:59-05:00");
  const february = new Date("2030-01-31T19:00:00-05:00");

  // Act
  setSystemTime(january);
  recordUsage("git push");
  recordUsage("git push");
  recordUsage("other calls");
  setSystemTime(february);
  recordUsage("native PR update");
  delete process.env.OMP_SOFT_BOUNDARY_USAGE;
  const report = usageReport();

  // Assert
  const monthlyCounts = report.split("\n").filter((line) =>
    line.includes("(UTC) — Total calls:") || /^  (git push|native PR update):/.test(line)
  );
  expect(monthlyCounts).toEqual([
    "2030-01 (UTC) — Total calls: 3",
    "  native PR update: 0",
    "  git push: 2",
    "2030-02 (UTC) — Total calls: 1",
    "  native PR update: 1",
    "  git push: 0",
  ]);
});

test("when multiple Bun sessions record in the same state directory, the report includes all their calls", () => {
  // Arrange
  process.env.OMP_SOFT_BOUNDARY_USAGE = "1";
  const moduleUrl = import.meta.resolve("../../usage/local-usage.ts");
  const source = `
    import { recordUsage } from ${JSON.stringify(moduleUrl)};
    recordUsage("file edit");
    recordUsage("file edit");
  `;
  const env = { ...process.env, XDG_STATE_HOME: stateHome, OMP_SOFT_BOUNDARY_USAGE: "1" };

  // Act
  execFileSync(process.execPath, ["-e", source], { env });
  execFileSync(process.execPath, ["-e", source], { env });
  const report = usageReport();

  // Assert
  expect(report).toMatch(/^Total calls: 4 \(4 recognized\)$/m);
});

test("when the database is corrupt, the report distinguishes failure from no observations", () => {
  // Arrange
  mkdirSync(storageDirectory, { mode: 0o700 });
  writeFileSync(databasePath, "not a SQLite database", { mode: 0o600 });

  // Act
  const report = usageReport();

  // Assert
  expect(report).toBe("Local usage data is unavailable.");
});

test("when storage cannot be opened, recording leaves the existing file untouched", () => {
  // Arrange
  process.env.OMP_SOFT_BOUNDARY_USAGE = "1";
  const existingFile = "do not replace";
  writeFileSync(storageDirectory, existingFile);

  // Act
  recordUsage("git push");

  // Assert
  expect(readFileSync(storageDirectory, "utf8")).toBe("do not replace");
});
