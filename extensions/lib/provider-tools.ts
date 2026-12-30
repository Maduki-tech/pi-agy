/**
 * agy bridge tool projection policy on top of the shared runtime helper.
 *
 * Self-delegation tools are excluded so agy cannot call back into Pi's
 * delegation loop, and the bridge's own built-in names are reserved by the
 * caller. The generic sanitization, schema normalization, collision handling,
 * and ordering live in `@juanbenjumea/pi-agent-runtime/mcp`.
 */

import {
  POLL_TOOL_NAME,
  READ_RESULT_TOOL_NAME,
  bridgeToolsFingerprint,
  normalizeBridgeInputSchema,
  projectBridgeTools as projectRuntimeBridgeTools,
  type BridgeToolDef,
  type ProviderToolSource,
} from "@juanbenjumea/pi-agent-runtime/mcp";

export {
  POLL_TOOL_NAME,
  READ_RESULT_TOOL_NAME,
  bridgeToolsFingerprint,
  normalizeBridgeInputSchema,
  type BridgeToolDef,
  type ProviderToolSource,
};

/** Tools that must never be bridged back into agy: self-delegation loops burn quota. */
const BRIDGE_EXCLUDED_TOOL_NAMES = new Set(["askantigravity"]);

function isBridgableToolName(name: string): boolean {
  const lowered = name.toLowerCase();
  if (lowered === "agy" || lowered.startsWith("agy_") || lowered.startsWith("agy-")) return false;
  return !BRIDGE_EXCLUDED_TOOL_NAMES.has(lowered);
}

export const READ_ONLY_BRIDGE_TOOL_NAMES = [
  "agy_sessions_list",
  "agy_quota_report",
  "agy_model_catalog",
  "activate_skill",
] as const;

/**
 * Names the bridge answers itself (sessions, quota, catalog, activate_skill,
 * bridge_poll_result, bridge_read_result). A projected Pi tool must never take
 * one: dispatch routes the name to the built-in first.
 */
export const BUILTIN_BRIDGE_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...READ_ONLY_BRIDGE_TOOL_NAMES, POLL_TOOL_NAME, READ_RESULT_TOOL_NAME,
]);

export const LEAN_TOOL_INFO_NAME = "bridge_tool_info";
export const LEAN_RESERVED_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...BUILTIN_BRIDGE_TOOL_NAMES, LEAN_TOOL_INFO_NAME,
]);

/**
 * Project Pi tools into bridge definitions: exclude self-delegation, sanitize
 * MCP names, drop unserializable schemas, and sort by advertised name so a
 * permutation of the same set does not invalidate prompt caches.
 */
export function projectBridgeTools(
  sources: readonly ProviderToolSource[],
  options?: { reserved?: ReadonlySet<string> },
): BridgeToolDef[] {
  return projectRuntimeBridgeTools(sources, {
    ...(options?.reserved ? { reserved: options.reserved } : {}),
    exclude: (name) => !isBridgableToolName(name),
  });
}
