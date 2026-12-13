// File system errors can include the source and destination even in their first line.
export function logFailure(operation: string, error: unknown) {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  const detail = typeof code === "string" && /^E[A-Z0-9_]{1,28}$/.test(code) ? " (" + code + ")" : "";
  process.stderr.write(operation + detail + "\n");
}
