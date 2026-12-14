export type GitHubWrite = {
  action: string;
  target?: string;
  targetUnresolved?: boolean;
  requiresLiteralRepository?: true;
  gitOptions?: string[];
  remote?: string;
  description?: string;
  title?: string;
  body?: string;
};
