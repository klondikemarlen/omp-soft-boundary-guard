#!/usr/bin/env bun
import { usageReport } from "../usage/local-usage.ts";

const args = process.argv.slice(2);
const help = "Usage: soft-boundary-guard usage\n  usage  Show local guard feature counts.";

if (args.length === 1 && args[0] === "usage") {
  console.log(usageReport());
} else if (!args.length || (args.length === 1 && ["--help", "-h"].includes(args[0]))) {
  console.log(help);
} else {
  console.error(help);
  process.exitCode = 1;
}
