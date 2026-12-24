export type Agent = 'claude-code' | 'codex' | 'antigravity' | 'opencode';

/**
 * prompt: vendor's system prompt text    tool: a built-in tool definition
 * file:   CLAUDE.md, AGENTS.md, ...      skill: a skill's name and description
 * mcp:    an MCP server and its tools
 */
export type Kind = 'prompt' | 'tool' | 'file' | 'skill' | 'mcp';

/** One named piece of the text an agent was given. */
export interface Item {
  kind: Kind;
  name: string;
  text: string;
  /** Overrides who wrote it, when the record itself says so. */
  who?: Who;
}

export type Who = 'you' | 'them';

/** What one session was given before the first message was answered. */
export interface Snapshot {
  agent: Agent;
  /** Where it ran: terminal, desktop app, ... Prompts differ between them. */
  surface: string;
  /** A setting that swaps large parts of the prompt or the tools, so sessions with and without it aren't compared. */
  mode: { prompt?: string; tool?: string };
  version: string | null;
  model: string | null;
  /** Epoch milliseconds. */
  time: number;
  /** The agent's own id for it. */
  session?: string;
  /** The file that holds the whole session, for agents that keep one each. */
  record?: string;
  /** Working directory, or '' when it isn't recorded. */
  project: string;
  items: Item[];
  /** Kinds this session recorded. A missing kind means "unknown", not "none". */
  recorded: Kind[];
}

export interface ReadResult {
  agent: Agent;
  snapshots: Snapshot[];
  /** Session files that could not be read or understood. */
  unreadable: number;
  /** Why a source was skipped or is incomplete, for the reader of the report. */
  note?: string;
}

export interface ReadOptions {
  home: string;
  env: Record<string, string | undefined>;
  onProgress?: (done: number, total: number) => void;
}

export interface Line {
  item: string;
  text: string;
}

/** One place (surface, model, project) where a change was seen. */
export interface Sighting {
  surface: string;
  model: string | null;
  project: string;
  /** Last session without the change, first session with it. */
  before: number;
  after: number;
  fromVersion: string | null;
  toVersion: string | null;
}

export interface Change {
  id: string;
  agent: Agent;
  /** Null when the record doesn't say whose it is. */
  who: Who | null;
  kind: Kind;
  /** First session that had it. */
  time: number;
  title: string;
  added: Line[];
  removed: Line[];
  /** Rough size difference, at four characters a token. */
  tokens: number;
  /** True when sessions of one and the same version had both texts. Null: version not recorded. */
  sameVersion: boolean | null;
  seen: Sighting[];
  /** The MCP server that brought the text along or took it away. */
  server: string | null;
}
