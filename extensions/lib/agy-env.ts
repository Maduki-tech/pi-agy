/**
 * Environment shared by agy child processes launched by pi-agy.
 *
 * - `AGY_CLI_DISABLE_AUTO_UPDATE`: agy 1.6.x's background updater can replace
 *   the executable a live warm provider child is running from (it even deletes
 *   the previous binary while other CLI sessions use it). Package launches do
 *   not self-update; users still update `agy` on their own.
 * - `AGY_CLI_AUTO_COMPACT_OVERRIDE` (provider turns only): Pi owns the
 *   conversation transcript and context window. Raising agy's own compaction
 *   threshold to 99% of the model window keeps Pi's compaction ahead of an
 *   internal agy checkpoint that would silently diverge from the transcript.
 *
 * Verified in `agy` 1.6.4: the binary reads both variables, guarantees `acp`
 * honors the compaction override, and accepts `true|1|on` for the update flag.
 * Explicit values already present in the environment win.
 */
export function agyChildEnv(
  base: NodeJS.ProcessEnv = process.env,
  options: { autoCompact?: boolean } = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  if (env.AGY_CLI_DISABLE_AUTO_UPDATE === undefined) {
    env.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
  }
  if (options.autoCompact && env.AGY_CLI_AUTO_COMPACT_OVERRIDE === undefined) {
    env.AGY_CLI_AUTO_COMPACT_OVERRIDE = "99%";
  }
  return env;
}

/**
 * Resolve the `agy` executable for this package's launches.
 *
 * `PI_AGY_COMMAND` or `AGY_BINARY` can point at an exact binary (for example a
 * checked copy pinned outside `agy`'s auto-updater); otherwise PATH lookup is
 * unchanged. Explicit launch-time values win over process.env.
 */
export function agyCommand(env: NodeJS.ProcessEnv = process.env): string {
  return env.PI_AGY_COMMAND?.trim() || env.AGY_BINARY?.trim() || "agy";
}
