import { Database, type Statement } from "bun:sqlite";
import { closeSync, lstatSync, mkdirSync, openSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

export const USAGE_FEATURES = [
  "GitHub issue creation",
  "GitHub issue update",
  "GitHub pull request creation",
  "GitHub pull request update",
  "GitHub API write",
  "GitHub write",
  "native PR update",
  "git push",
  "git mutation",
  "file write",
  "file edit",
  "release/deploy",
  "other calls",
] as const;

export type UsageFeature = (typeof USAGE_FEATURES)[number];

type UsageCount = {
  month: string;
  feature: UsageFeature;
  count: number;
};

type UsageWriter = {
  path: string;
  database: Database;
  increment: Statement<unknown, [string, UsageFeature]>;
};

const NO_OBSERVATIONS = "No local usage observations.";
const UNAVAILABLE = "Local usage data is unavailable.";
let usageWriter: UsageWriter | undefined;

export function recordUsage(feature: UsageFeature): void {
  if (process.env.OMP_SOFT_BOUNDARY_USAGE !== "1" || !USAGE_FEATURES.includes(feature)) return;

  try {
    const month = new Date().toISOString().slice(0, 7);
    const writer = writerFor(usageDatabasePath());
    writer.increment.run(month, feature);
  } catch {
    // Analytics must not affect the guard decision or expose storage error details.
  }
}

export function usageReport(): string {
  try {
    const path = usageDatabasePath();
    requirePrivateDirectory(dirname(path));
    requirePrivateFile(path);

    const database = new Database(path, { readonly: true });
    try {
      database.run("PRAGMA busy_timeout = 250");
      const rows = database.query<UsageCount, []>(`
        SELECT month, feature, count FROM usage_counts ORDER BY month
      `).all();
      if (rows.length === 0) return NO_OBSERVATIONS;

      return formatReport(rows);
    } finally {
      database.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return NO_OBSERVATIONS;

    return UNAVAILABLE;
  }
}

function usageDatabasePath(): string {
  let stateHome = process.env.XDG_STATE_HOME;
  if (!stateHome || !isAbsolute(stateHome)) stateHome = join(homedir(), ".local", "state");

  return join(stateHome, "omp-soft-boundary-guard", "usage.sqlite");
}

function writerFor(path: string): UsageWriter {
  if (usageWriter?.path === path) return usageWriter;

  usageWriter?.database.close();
  usageWriter = undefined;

  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  requirePrivateDirectory(directory);

  // SQLite's default file mode is too broad; publish the private file before opening it.
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  requirePrivateFile(path);

  const database = new Database(path, { readwrite: true });
  try {
    database.run("PRAGMA busy_timeout = 250");
    database.run(`
      CREATE TABLE IF NOT EXISTS usage_counts (
        month TEXT NOT NULL,
        feature TEXT NOT NULL,
        count INTEGER NOT NULL CHECK (count > 0),
        PRIMARY KEY (month, feature)
      ) STRICT, WITHOUT ROWID
    `);
    const increment = database.query<unknown, [string, UsageFeature]>(`
      INSERT INTO usage_counts (month, feature, count) VALUES (?, ?, 1)
      ON CONFLICT (month, feature) DO UPDATE SET count = count + 1
    `);
    usageWriter = { path, database, increment };
    return usageWriter;
  } catch (error) {
    database.close();
    throw error;
  }
}

function requirePrivateDirectory(path: string): void {
  const directory = lstatSync(path);
  if (!directory.isDirectory() || !isPrivate(directory)) {
    throw new Error("Usage storage directory is not private");
  }
}

function requirePrivateFile(path: string): void {
  const file = lstatSync(path);
  if (!file.isFile() || file.nlink !== 1 || !isPrivate(file)) {
    throw new Error("Usage database file is not private");
  }
}

function isPrivate(stats: Stats): boolean {
  return (stats.mode & 0o077) === 0 && stats.uid === process.getuid?.();
}

function formatReport(rows: UsageCount[]): string {
  const countsByMonth = new Map<string, Map<UsageFeature, number>>();
  let totalCalls = 0;
  let recognizedCalls = 0;

  for (const { month, feature, count } of rows) {
    let counts = countsByMonth.get(month);
    if (!counts) {
      counts = new Map();
      countsByMonth.set(month, counts);
    }
    counts.set(feature, count);
    totalCalls += count;
    if (feature !== "other calls") recognizedCalls += count;
  }

  const lines = [
    `Observation window (UTC months): ${rows[0].month} to ${rows[rows.length - 1].month}`,
    `Total calls: ${totalCalls} (${recognizedCalls} recognized)`,
    "Unlisted months have no observations.",
  ];

  for (const [month, counts] of countsByMonth) {
    let monthTotal = 0;
    for (const count of counts.values()) monthTotal += count;

    lines.push("", `${month} (UTC) — Total calls: ${monthTotal}`);
    for (const feature of USAGE_FEATURES) {
      lines.push(`  ${feature}: ${counts.get(feature) ?? 0}`);
    }
  }

  return lines.join("\n");
}
