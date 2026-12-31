import type { BoundaryClassifier } from "../boundary/classifier.ts";
import type { ActiveBoundaryPolicy } from "../boundary/policy.ts";
import type { RuntimeContext } from "../boundary/omp-classifier.ts";

export type ToolInput = Record<string, unknown>;

export type ToolCallEvent = { toolName: string; input: ToolInput };

type FinalToolCallEvent = ToolCallEvent & { masked: boolean };

export type ToolResultEvent = {
  toolName: string;
  input: ToolInput;
  details: unknown;
  isError: boolean;
};

export type ToolCallVeto = { block: true; reason: string };

export type ToolCallResult =
  | ToolCallVeto
  | { input: ToolInput }
  | undefined;

export type HookContext = RuntimeContext & {
  cwd: string;
  hasUI?: boolean;
  boundaryPolicy?: ActiveBoundaryPolicy;
  boundaryClassifier?: BoundaryClassifier;
};

export type ToolCallHandler = (
  event: ToolCallEvent,
  context: HookContext,
) => ToolCallResult | Promise<ToolCallResult>;

export type FinalToolCallHandler = (
  event: FinalToolCallEvent,
  context: HookContext,
) => ToolCallVeto | undefined | Promise<ToolCallVeto | undefined>;

export type ToolResultHandler = (event: ToolResultEvent, context: HookContext) => void;

export type ExtensionAPI = {
  readonly supportsFinalToolCall?: true;
  on(event: "tool_call", handler: ToolCallHandler): void;
  on(event: "tool_call_final", handler: FinalToolCallHandler): void;
  on(event: "tool_result", handler: ToolResultHandler): void;
  sendUserMessage(content: string, options: { deliverAs: "steer" | "followUp" }): void;
  registerCommand?(name: string, command: {
    description: string;
    getArgumentCompletions?: (prefix: string) => Array<{ value: string; label: string; description: string }> | null;
    handler: (args: string, context: {
      ui: { notify(message: string, type?: "info" | "warning" | "error"): void };
    }) => Promise<void>;
  }): void;
};
