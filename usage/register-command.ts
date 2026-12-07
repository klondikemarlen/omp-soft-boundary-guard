import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type { ExtensionAPI } from "../extension/contract.ts";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../bin/soft-boundary-guard.ts", import.meta.url));

export function registerUsageCommand(pi: ExtensionAPI): void {
  pi.registerCommand?.("soft-boundary-guard", {
    description: "Inspect the soft boundary guard",
    getArgumentCompletions: (prefix) => "usage".startsWith(prefix)
      ? [{ value: "usage", label: "usage", description: "Show local guard feature counts" }]
      : null,
    async handler(args, context) {
      const argv = args.trim() ? args.trim().split(/\s+/) : [];
      try {
        const { stdout } = await run(cli, argv, { cwd: import.meta.dir });
        context.ui.notify(stdout.trimEnd(), "info");
      } catch (error) {
        const failure = error as Error & { stderr?: string };
        context.ui.notify(failure.stderr?.trimEnd() || failure.message, "error");
      }
    },
  });
}
