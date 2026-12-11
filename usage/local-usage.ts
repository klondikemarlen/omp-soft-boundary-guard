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

const CLASSIFIER_OUTCOMES = ["skipped", "unavailable", "classified"] as const;
const CLASSIFIER_SOURCES = ["none", "custom", "ollama/qwen3:1.7b"] as const;
const TOKEN_METRICS = [
  ["input", "input"],
  ["output", "output"],
  ["cacheRead", "cache read"],
  ["cacheWrite", "cache write"],
] as const;

type ClassifierOutcome = (typeof CLASSIFIER_OUTCOMES)[number];
type ClassifierSource = (typeof CLASSIFIER_SOURCES)[number];
type TokenMetric = (typeof TOKEN_METRICS)[number][0];
type ClassifierTokens = Partial<Record<TokenMetric, number>>;

type UsageCount = {
  month: string;
  feature: UsageFeature;
  count: number;
};

type ClassifierUsageCount = UsageCount & {
  source: ClassifierSource;
  outcome: ClassifierOutcome;
} & Record<`${TokenMetric}_total` | `${TokenMetric}_reported`, number>;

type FeatureIncrement = Statement<unknown, [string, UsageFeature]>;
type ClassifierIncrement = Statement<unknown, [
  month: string,
  feature: UsageFeature,
  source: ClassifierSource,
  outcome: ClassifierOutcome,
  input: number | null,
  output: number | null,
  cacheRead: number | null,
  cacheWrite: number | null,
]>;

type UsageWriter = {
  path: string;
  database: Database;
  incrementFeature?: FeatureIncrement;
  incrementClassifier?: ClassifierIncrement;
};

const NO_OBSERVATIONS = "No local usage observations.";
const UNAVAILABLE = "Local usage data is unavailable.";
let usageWriter: UsageWriter | undefined;

export function usageFeatureFor(action?: string): UsageFeature {
  if (!action) return "other calls";

  return USAGE_FEATURES.find((feature) => feature === action) ?? "other calls";
}

export function recordUsage(feature: UsageFeature): void {
  if (process.env.OMP_SOFT_BOUNDARY_USAGE !== "1" || !USAGE_FEATURES.includes(feature)) return;

  try {
    const month = new Date().toISOString().slice(0, 7);
    const writer = writerFor(usageDatabasePath());
    const increment = writer.incrementFeature ??= prepareFeatureIncrement(writer.database);
    increment.run(month, feature);
  } catch {
    // Analytics must not affect the guard decision or expose storage error details.
  }
}

export function recordClassifierUsage(
  feature: UsageFeature,
  outcome: ClassifierOutcome,
  source: ClassifierSource,
  tokens?: ClassifierTokens,
): void {
  if (process.env.OMP_SOFT_BOUNDARY_USAGE !== "1" || !USAGE_FEATURES.includes(feature)) return;
  if (!CLASSIFIER_OUTCOMES.includes(outcome) || !CLASSIFIER_SOURCES.includes(source)) return;

  try {
    const month = new Date().toISOString().slice(0, 7);
    const writer = writerFor(usageDatabasePath());
    const increment = writer.incrementClassifier ??= prepareClassifierIncrement(writer.database);
    const reportedTokens = outcome === "skipped" ? undefined : tokens;
    increment.run(
      month,
      feature,
      source,
      outcome,
      reportedTokenCount(reportedTokens?.input),
      reportedTokenCount(reportedTokens?.output),
      reportedTokenCount(reportedTokens?.cacheRead),
      reportedTokenCount(reportedTokens?.cacheWrite),
    );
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
      return formatUsageReport(database);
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
    usageWriter = { path, database };
    return usageWriter;
  } catch (error) {
    database.close();
    throw error;
  }
}

function prepareFeatureIncrement(database: Database): FeatureIncrement {
  database.run(`
    CREATE TABLE IF NOT EXISTS usage_counts (
      month TEXT NOT NULL,
      feature TEXT NOT NULL,
      count INTEGER NOT NULL CHECK (count > 0),
      PRIMARY KEY (month, feature)
    ) STRICT, WITHOUT ROWID
  `);
  return database.query(`
    INSERT INTO usage_counts (month, feature, count) VALUES (?, ?, 1)
    ON CONFLICT (month, feature) DO UPDATE SET count = count + 1
  `);
}

function prepareClassifierIncrement(database: Database): ClassifierIncrement {
  const tokenColumns = TOKEN_METRICS.flatMap(([metric]) => [`${metric}_total`, `${metric}_reported`]);
  const tokenDefinitions = tokenColumns.map((column) => `${column} INTEGER NOT NULL CHECK (${column} >= 0)`);
  const tokenValues = TOKEN_METRICS.map((_, index) => {
    const parameter = `?${index + 5}`;
    return `coalesce(${parameter}, 0), ${parameter} IS NOT NULL`;
  });
  const tokenIncrements = tokenColumns.map((column) => `${column} = ${column} + excluded.${column}`);

  database.run(`
    CREATE TABLE IF NOT EXISTS classifier_usage_counts (
      month TEXT NOT NULL,
      feature TEXT NOT NULL,
      source TEXT NOT NULL,
      outcome TEXT NOT NULL,
      count INTEGER NOT NULL CHECK (count > 0),
      ${tokenDefinitions.join(",\n      ")},
      PRIMARY KEY (month, feature, source, outcome)
    ) STRICT, WITHOUT ROWID
  `);
  return database.query(`
    INSERT INTO classifier_usage_counts (month, feature, source, outcome, count, ${tokenColumns.join(", ")})
    VALUES (?1, ?2, ?3, ?4, 1, ${tokenValues.join(", ")})
    ON CONFLICT (month, feature, source, outcome) DO UPDATE SET
      count = count + 1,
      ${tokenIncrements.join(",\n      ")}
  `);
}

function reportedTokenCount(value: number | undefined): number | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;

  return null;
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

function formatUsageReport(database: Database): string {
  const tables = database.query<{ name: string }, []>(`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('usage_counts', 'classifier_usage_counts')
  `).all();
  const sections: string[] = [];

  if (tables.some(({ name }) => name === "usage_counts")) {
    const rows = database.query<UsageCount, []>(`
      SELECT month, feature, count FROM usage_counts ORDER BY month
    `).all();
    if (rows.length > 0) sections.push(formatFeatureReport(rows));
  }

  if (tables.some(({ name }) => name === "classifier_usage_counts")) {
    const rows = database.query<ClassifierUsageCount, []>(`
      SELECT * FROM classifier_usage_counts ORDER BY month, feature, source, outcome
    `).all();
    if (rows.length > 0) sections.push(formatClassifierReport(rows));
  }

  if (sections.length === 0) return NO_OBSERVATIONS;

  return sections.join("\n\n");
}

function formatFeatureReport(rows: UsageCount[]): string {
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

function formatClassifierReport(rows: ClassifierUsageCount[]): string {
  const lines = ["Classifier usage (UTC months)"];
  let month = "";

  for (const row of rows) {
    if (row.month !== month) {
      month = row.month;
      lines.push("", `${month} (UTC)`);
    }

    const label = `${row.feature} | ${row.source} | ${row.outcome}`;
    if (row.outcome === "skipped") {
      lines.push(`  ${label}: ${row.count} (no attempts)`);
      continue;
    }

    const tokenCounts = TOKEN_METRICS.map(([metric, name]) => {
      const value = formatTokenCount(row[`${metric}_total`], row[`${metric}_reported`], row.count);
      return `${name}: ${value}`;
    });
    lines.push(`  ${label} | attempts: ${row.count}`, `    Tokens — ${tokenCounts.join(", ")}`);
  }

  return lines.join("\n");
}

function formatTokenCount(total: number, reported: number, attempts: number): string {
  if (reported === 0) return "unknown";
  if (reported < attempts) return `${total} (partial: ${reported}/${attempts} reported)`;

  return String(total);
}
