type Level = "info" | "warn" | "error";

function emit(level: Level, msg: string, fields?: Record<string, unknown>) {
  const line: Record<string, unknown> = {
    t: new Date().toISOString(),
    level,
    msg,
    ...fields,
  };
  const out = JSON.stringify(line, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  if (level === "error") console.error(out);
  else console.log(out);
}

export const log = {
  info: (msg: string, fields?: Record<string, unknown>) => emit("info", msg, fields),
  warn: (msg: string, fields?: Record<string, unknown>) => emit("warn", msg, fields),
  error: (msg: string, fields?: Record<string, unknown>) => emit("error", msg, fields),
};
