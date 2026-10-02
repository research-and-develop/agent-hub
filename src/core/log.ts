/**
 * Structured logger that writes ONLY to stderr.
 *
 * stdout belongs to the protocol: it is the MCP stdio transport for
 * `dist/mcp.js`, and the hook contract (JSON the agent harness parses) for
 * `dist/hub.js hook …`. A single stray line on stdout corrupts both, so
 * nothing in src/core or src/mcp may write there — guarded by
 * src/guards/no-stdout-in-core.test.ts.
 *
 * Format is one JSON object per line, so a harness that captures stderr
 * still gets machine-readable output. Level comes from AGENT_HUB_LOG_LEVEL.
 */

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 90 } as const;
export type LogLevel = keyof typeof LEVELS;

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(name: string): Logger;
}

export type LogSink = (line: string) => void;

const stderrSink: LogSink = (line) => {
  process.stderr.write(line + '\n');
};

export function parseLogLevel(raw: string | undefined): LogLevel {
  const v = raw?.trim().toLowerCase();
  return v !== undefined && v in LEVELS ? (v as LogLevel) : 'warn';
}

export function createLogger(
  name: string,
  opts: { level?: LogLevel; sink?: LogSink } = {},
): Logger {
  const level = opts.level ?? parseLogLevel(process.env.AGENT_HUB_LOG_LEVEL);
  const sink = opts.sink ?? stderrSink;
  const threshold = LEVELS[level];

  const emit = (lvl: Exclude<LogLevel, 'silent'>, msg: string, fields?: Record<string, unknown>) => {
    if (LEVELS[lvl] < threshold) return;
    sink(JSON.stringify({ ts: new Date().toISOString(), level: lvl, name, msg, ...fields }));
  };

  return {
    debug: (msg, fields) => emit('debug', msg, fields),
    info: (msg, fields) => emit('info', msg, fields),
    warn: (msg, fields) => emit('warn', msg, fields),
    error: (msg, fields) => emit('error', msg, fields),
    child: (sub) => createLogger(`${name}:${sub}`, { level, sink }),
  };
}
