import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { recordClassifierUsage, recordUsage, usageReport, type UsageFeature } from "../../usage/local-usage.ts";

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
  recordClassifierUsage("git push", "classified", "ollama/qwen3:1.7b");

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

test("when Bun sessions record concurrently, the report aggregates their calls and classifier attempts", async () => {
  // Arrange
  const run = promisify(execFile);
  const moduleUrl = import.meta.resolve("../../usage/local-usage.ts");
  const source = `
    import { recordClassifierUsage, recordUsage } from ${JSON.stringify(moduleUrl)};
    Date.prototype.toISOString = () => "2030-01-15T00:00:00.000Z";
    recordUsage("file edit");
    recordUsage("file edit");
    recordClassifierUsage("file edit", "classified", "ollama/qwen3:1.7b", { input: 11, cacheRead: 0 });
    recordClassifierUsage("file edit", "classified", "ollama/qwen3:1.7b", { input: 3 });
  `;
  const env = {
    ...process.env,
    XDG_STATE_HOME: stateHome,
    OMP_SOFT_BOUNDARY_USAGE: "1",
  };

  // Act
  await Promise.all([
    run(process.execPath, ["-e", source], { env }),
    run(process.execPath, ["-e", source], { env }),
  ]);
  const report = usageReport();

  // Assert
  const observedCounts = report.split("\n").filter((line) =>
    line.startsWith("Total calls:") || line.includes("| attempts:") || line.startsWith("    Tokens")
  );
  expect(observedCounts).toEqual([
    "Total calls: 4 (4 recognized)",
    "  file edit | ollama/qwen3:1.7b | classified | attempts: 4",
    "    Tokens — input: 28, output: unknown, cache read: 0 (partial: 2/4 reported), cache write: unknown",
  ]);
});

test("when an existing database has only feature counts, the report retains its feature totals", () => {
  // Arrange
  writeLegacyUsageDatabase();

  // Act
  const report = usageReport();

  // Assert
  const sections = report.split("\n").filter((line) =>
    line.startsWith("Total calls:") || line.startsWith("Classifier usage")
  );
  expect(sections).toEqual(["Total calls: 7 (7 recognized)"]);
});

test("when a report reads a legacy database, it does not migrate the stored data", () => {
  // Arrange
  writeLegacyUsageDatabase();
  const originalContents = readFileSync(databasePath);

  // Act
  usageReport();

  // Assert
  expect(readFileSync(databasePath)).toEqual(originalContents);
});

test("when only classifier observations exist and collection is off, the report distinguishes attempts, skips, and token coverage", () => {
  // Arrange
  process.env.OMP_SOFT_BOUNDARY_USAGE = "1";
  setSystemTime(new Date("2030-01-15T00:00:00Z"));
  recordClassifierUsage("git push", "classified", "ollama/qwen3:1.7b", {
    input: 10,
    output: 0,
    cacheWrite: 5,
  });
  recordClassifierUsage("git push", "classified", "ollama/qwen3:1.7b", {
    output: 0,
    cacheWrite: 2,
  });
  recordClassifierUsage("git push", "skipped", "none", {
    input: 500,
  });
  recordClassifierUsage("git push", "classified", "custom");
  recordClassifierUsage("git push", "unavailable", "ollama/qwen3:1.7b", {
    input: 8,
  });
  setSystemTime(new Date("2030-02-01T00:00:00Z"));
  recordClassifierUsage("file edit", "classified", "ollama/qwen3:1.7b", {
    input: 12,
    output: 1,
    cacheRead: 2,
    cacheWrite: 3,
  });
  delete process.env.OMP_SOFT_BOUNDARY_USAGE;

  // Act
  const report = usageReport();

  // Assert
  expect(report.split("\n")).toEqual([
    "Classifier usage (UTC months)",
    "",
    "2030-01 (UTC)",
    "  git push | custom | classified | attempts: 1",
    "    Tokens — input: unknown, output: unknown, cache read: unknown, cache write: unknown",
    "  git push | none | skipped: 1 (no attempts)",
    "  git push | ollama/qwen3:1.7b | classified | attempts: 2",
    "    Tokens — input: 10 (partial: 1/2 reported), output: 0, cache read: unknown, cache write: 7",
    "  git push | ollama/qwen3:1.7b | unavailable | attempts: 1",
    "    Tokens — input: 8, output: unknown, cache read: unknown, cache write: unknown",
    "",
    "2030-02 (UTC)",
    "  file edit | ollama/qwen3:1.7b | classified | attempts: 1",
    "    Tokens — input: 12, output: 1, cache read: 2, cache write: 3",
  ]);
});

test("when caller data is passed as classifier accounting dimensions or tokens, it is not written to disk", () => {
  // Arrange
  process.env.OMP_SOFT_BOUNDARY_USAGE = "1";
  type ClassifierOutcome = Parameters<typeof recordClassifierUsage>[1];
  type ClassifierSource = Parameters<typeof recordClassifierUsage>[2];
  const privatePath = "/private/repo/file.ts";
  const privateReply = "private reply";
  const privateCredential = "unapproved credential";
  const privatePrompt = "private prompt";

  // Act
  recordClassifierUsage(privatePath as UsageFeature, "classified", "custom");
  recordClassifierUsage("file edit", privateReply as ClassifierOutcome, "custom");
  recordClassifierUsage("file edit", "classified", privateCredential as ClassifierSource);
  recordClassifierUsage("file edit", "classified", "custom", {
    input: privatePrompt as unknown as number,
  });

  // Assert
  const contents = readFileSync(databasePath);
  const leakedValues = [privatePath, privateReply, privateCredential, privatePrompt].filter((value) =>
    contents.includes(value)
  );
  expect(leakedValues).toEqual([]);
});

test("when an attempt reports invalid token counts, the report leaves those counts unknown", () => {
  // Arrange
  process.env.OMP_SOFT_BOUNDARY_USAGE = "1";
  recordClassifierUsage("file edit", "classified", "custom", {
    input: 1.5,
    output: Infinity,
    cacheRead: -5,
    cacheWrite: 0,
  });

  // Act
  const report = usageReport();

  // Assert
  expect(report).toContain(
    "file edit | custom | classified | attempts: 1\n" +
    "    Tokens — input: unknown, output: unknown, cache read: unknown, cache write: 0",
  );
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
  recordClassifierUsage("git push", "classified", "ollama/qwen3:1.7b");

  // Assert
  expect(readFileSync(storageDirectory, "utf8")).toBe("do not replace");
});

function writeLegacyUsageDatabase(): void {
  mkdirSync(storageDirectory, { mode: 0o700 });
  writeFileSync(databasePath, "", { mode: 0o600 });
  const database = new Database(databasePath);
  try {
    database.run(`
      CREATE TABLE usage_counts (
        month TEXT NOT NULL,
        feature TEXT NOT NULL,
        count INTEGER NOT NULL CHECK (count > 0),
        PRIMARY KEY (month, feature)
      ) STRICT, WITHOUT ROWID
    `);
    database.run("INSERT INTO usage_counts VALUES ('2030-01', 'git push', 7)");
  } finally {
    database.close();
  }
}
