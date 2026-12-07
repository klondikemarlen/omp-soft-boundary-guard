import { usageReport } from "../usage/local-usage.ts";

if (process.argv.length > 2) {
  process.stderr.write("Usage: guard-usage (no arguments)\n");
  process.exitCode = 1;
} else {
  process.stdout.write(`${usageReport()}\n`);
}
