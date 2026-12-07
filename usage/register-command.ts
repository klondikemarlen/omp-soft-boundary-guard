import type { ExtensionAPI } from "../extension/contract.ts";
import { usageReport } from "./local-usage.ts";

export function registerUsageCommand(pi: ExtensionAPI): void {
  pi.registerCommand?.("guard-usage", {
    description: "Show local soft-boundary guard usage",
    async handler(args, context) {
      if (args.trim()) {
        context.ui.notify("Usage: /guard-usage (no arguments)", "warning");
        return;
      }

      context.ui.notify(usageReport(), "info");
    },
  });
}
