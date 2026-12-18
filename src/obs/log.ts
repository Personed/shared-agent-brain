export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogContext = Record<string, unknown>;

const levelWeight: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const sensitiveKeyPattern = /(secret|token|password|authorization|apikey|api_key)/i;

function redact(context: LogContext): LogContext {
  return Object.fromEntries(
    Object.entries(context).map(([key, value]) => [
      key,
      sensitiveKeyPattern.test(key) ? "[redacted]" : value,
    ]),
  );
}

function serializeError(error: unknown): unknown {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
    };
  }
  return error;
}

export interface Logger {
  debug(message: string, context?: LogContext): void;
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, context?: LogContext): void;
  child(context: LogContext): Logger;
}

export function createLogger(options: { level?: LogLevel; context?: LogContext } = {}): Logger {
  const minLevel = options.level ?? "info";
  const baseContext = options.context ?? {};

  function write(level: LogLevel, message: string, context: LogContext = {}): void {
    if (levelWeight[level] < levelWeight[minLevel]) {
      return;
    }

    const merged = redact({ ...baseContext, ...context });
    if (merged.error !== undefined) {
      merged.error = serializeError(merged.error);
    }

    const line = JSON.stringify({
      timestamp: new Date().toISOString(),
      level,
      message,
      ...merged,
    });

    if (level === "error") {
      console.error(line);
    } else if (level === "warn") {
      console.warn(line);
    } else {
      console.log(line);
    }
  }

  return {
    debug: (message, context) => write("debug", message, context),
    info: (message, context) => write("info", message, context),
    warn: (message, context) => write("warn", message, context),
    error: (message, context) => write("error", message, context),
    child: (context) =>
      createLogger({
        level: minLevel,
        context: { ...baseContext, ...context },
      }),
  };
}

export function newRequestId(): string {
  return crypto.randomUUID();
}
