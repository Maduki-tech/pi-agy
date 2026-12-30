/**
 * Localhost MCP bridge: exposes Pi-side context and active Pi tools to agy.
 *
 * The hardened loopback server, session lifecycle, parking, and result paging
 * live in `@juanbenjumea/pi-agent-runtime/mcp`. This wrapper keeps agy's own
 * configuration directory, preferred-port/stable-dir policy, read-only
 * built-ins, lean discovery mode, and health/status surface.
 */

import { rm } from "node:fs/promises";

import {
  READ_RESULT_TOOL_NAME,
  startMcpBridge as startRuntimeBridge,
  type BridgeExtraTool,
  type BridgePark,
  type BridgeParkHandler,
  type BridgeToolResult,
  type McpBridgeHandle as RuntimeBridgeHandle,
} from "@juanbenjumea/pi-agent-runtime/mcp";

import {
  BRIDGE_MCP_PATH,
  BRIDGE_TOKEN_HEADER,
  allocateBridgeConfigDir,
  preferredBridgePort,
  stableBridgeConfigDir,
  stageLeanHome,
  sweepStaleBridgeDirs,
  sweepStaleLeanHomes,
  writeBridgeConfig,
  type LeanBridgeProfile,
} from "./provider-mcp-config.js";
import { MAX_BRIDGED_RESULT_CHARS, truncate } from "./output.js";
import { PROVIDER_DRIVER_IDLE_MS } from "./provider-driver.js";
import { createReadOnlyBridgeTools, stringArg } from "./provider-mcp-tools.js";
import {
  BUILTIN_BRIDGE_TOOL_NAMES,
  LEAN_TOOL_INFO_NAME,
  POLL_TOOL_NAME,
  type BridgeToolDef,
} from "./provider-tools.js";

export { BRIDGE_TOKEN_HEADER } from "./provider-mcp-config.js";
export { BUILTIN_BRIDGE_TOOL_NAMES } from "./provider-tools.js";
export { MAX_BRIDGED_RESULT_CHARS };

export type { BridgePark, BridgeParkHandler, BridgeToolResult };

/** Async escalation threshold: park requests longer than this early-ack so agy's 180s timeout is avoided. */
export const DEFAULT_PARK_ESCALATE_MS = 20_000;
/** Leave headroom under agy's 180s MCP deadline. */
const DEFAULT_POLL_WAIT_MS = 110_000;
/**
 * An MCP session belongs to a warm agy child. The child is replaced only after
 * the provider's cache window, so keep its bridge session alive a little longer
 * than that.
 */
export const DEFAULT_BRIDGE_SESSION_IDLE_MS = PROVIDER_DRIVER_IDLE_MS + 5 * 60_000;

const MAX_LEAN_TOOL_INFO_CHARS = 12_000;

/**
 * Largest tool-result text delivered inline. agy 1.5.30+/1.6.x replaces a tool
 * result over 10,240 bytes with a link to a file; page anything larger via
 * `bridge_read_result`.
 */
export const MAX_INLINE_RESULT_BYTES = 9_600;

/** What the bridge can actually advertise, as agy would see it. */
export interface McpBridgeHealth {
  ok: boolean;
  toolCount: number;
  error?: string;
}

export interface McpBridgeHandle {
  /** Directory to pass as extra agy `--add-dir`. */
  configDir: string;
  /** Local server URL (debugging only; agy reads it from the config file). */
  url: string;
  stop: () => Promise<void>;
  stageLeanHome: () => Promise<LeanBridgeProfile>;
  setTools: (tools: BridgeToolDef[], options?: { lean?: boolean }) => void;
  setParkHandler: (handler: BridgeParkHandler | undefined) => void;
  completePark: (callId: string, result: BridgeToolResult) => boolean;
  hasUnfetchedResult: (callId: string) => boolean;
  failAllParks: (message: string) => void;
  discardParks: (callIds: Iterable<string>) => void;
  reapIdleSessions: () => Promise<void>;
  health: () => McpBridgeHealth;
  describe: () => {
    configDir: string;
    url: string;
    toolCount: number;
    toolsListed: number;
    catalogError?: string;
    pendingResults: number;
    waitingPolls: number;
    listening: boolean;
  };
}

export interface StartMcpBridgeOptions {
  sessionId?: string;
  escalateAfterMs?: number;
  pollWaitMs?: number;
  sessionCap?: number;
  sessionIdleMs?: number;
  idleSweep?: "auto" | "manual";
}

export async function startMcpBridge(
  dir: string,
  options?: StartMcpBridgeOptions,
): Promise<McpBridgeHandle | undefined> {
  const escalateAfterMs = options?.escalateAfterMs ?? DEFAULT_PARK_ESCALATE_MS;
  const pollWaitMs = options?.pollWaitMs ?? DEFAULT_POLL_WAIT_MS;
  const sessionCap =
    Number.isFinite(options?.sessionCap) && (options?.sessionCap ?? 16) > 0
      ? Math.floor(options?.sessionCap ?? 16)
      : 16;
  const sessionIdleMs =
    Number.isFinite(options?.sessionIdleMs) && (options?.sessionIdleMs ?? DEFAULT_BRIDGE_SESSION_IDLE_MS) > 0
      ? (options?.sessionIdleMs ?? DEFAULT_BRIDGE_SESSION_IDLE_MS)
      : DEFAULT_BRIDGE_SESSION_IDLE_MS;

  const readOnlyTools = createReadOnlyBridgeTools(dir);
  const readOnlyExtraTools: BridgeExtraTool[] = readOnlyTools.list().map((definition) => ({
    name: definition.name,
    description: definition.description,
    inputSchema: definition.inputSchema,
    handler: async (args) => {
      const call = readOnlyTools.handler(definition.name);
      if (!call) return { text: `Bridge tool failed: Unknown tool: ${definition.name}`, isError: true };
      const result = await call(args);
      const text = result.content
        .filter((block): block is { type: "text"; text: string } => block.type === "text")
        .map((block) => block.text)
        .join("\n");
      return { text, isError: result.isError === true };
    },
  }));

  const leanTool: BridgeExtraTool = {
    name: LEAN_TOOL_INFO_NAME,
    description: "Return the exact argument schema for one active Pi tool by its MCP name. Does not execute the tool.",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    handler: (args, context) => {
      const target = stringArg(args.name);
      if (!target) return { text: "A Pi tool name is required.", isError: true };
      const tool = context.tools().find((candidate) => candidate.name === target);
      if (!tool) return { text: "No active Pi tool with that MCP name.", isError: true };
      const info = JSON.stringify({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema });
      if (info.length > MAX_LEAN_TOOL_INFO_CHARS) {
        return { text: "The tool schema is too large for lean lookup.", isError: true };
      }
      return { text: info, isError: false };
    },
  };

  let leanDiscovery = false;
  let catalogError: string | undefined;
  const extraTools = (): BridgeExtraTool[] => {
    if (catalogError) return [];
    return [...(leanDiscovery ? [leanTool] : []), ...readOnlyExtraTools];
  };

  const bridgeToolDescription = (tool: BridgeToolDef): string =>
    `${tool.description} (Pi tool: runs with Pi permissions and review. Long calls over 20s report STILL RUNNING; fetch via ${POLL_TOOL_NAME}. Long results arrive paged; continue via ${READ_RESULT_TOOL_NAME}.)`;

  let runtime: RuntimeBridgeHandle | undefined;
  let configDir = "";
  let stopping = false;
  let leanHome: Promise<LeanBridgeProfile> | undefined;

  const createRuntime = (port: number): Promise<RuntimeBridgeHandle> =>
    startRuntimeBridge({
      tools: [],
      extraTools: extraTools(),
      serverName: "pi-agy-tools",
      implementationName: "pi-agy-bridge",
      serverVersion: "1",
      tokenHeader: BRIDGE_TOKEN_HEADER,
      path: BRIDGE_MCP_PATH,
      port,
      maxResultChars: 0,
      resultPaging: { maxInlineBytes: MAX_INLINE_RESULT_BYTES },
      toolDescription: bridgeToolDescription,
      filterAdvertisedTools: (tools) => (catalogError ? [] : tools),
      escalateAfterMs,
      pollWaitMs,
      escalationMessage: ({ callId, toolName }) =>
        [
          `STILL RUNNING: the Pi tool "${toolName}" has not finished yet.`,
          `Call ${POLL_TOOL_NAME} with callId "${callId}" to fetch the result. Poll again if it is still running; you may perform other tasks in between.`,
        ].join("\n"),
      sessionCap,
      sessionIdleMs,
      ...(options?.idleSweep ? { idleSweep: options.idleSweep } : {}),
      singleSessionFallback: false,
      inputBudget: true,
    });

  try {
    await sweepStaleBridgeDirs();
    const stableDir = stableBridgeConfigDir(dir, options?.sessionId);
    try {
      runtime = await createRuntime(preferredBridgePort(dir, options?.sessionId));
      configDir = stableDir;
    } catch {
      configDir = allocateBridgeConfigDir();
      runtime = await createRuntime(0);
    }
    const url = runtime.descriptor.url;
    const parsedUrl = new URL(url);
    const port = Number(parsedUrl.port);
    if (!port) throw new Error("bridge bound no port");
    const token = runtime.descriptor.headers.find((header) => header.name === BRIDGE_TOKEN_HEADER)?.value ?? "";
    if (!token) throw new Error("bridge did not issue a token");
    if (configDir === stableDir) await sweepStaleLeanHomes(configDir);
    await writeBridgeConfig(configDir, port, token);
    const activeRuntime = runtime;

    const catalogHealth = (): McpBridgeHealth => {
      if (catalogError) return { ok: false, toolCount: 0, error: catalogError };
      try {
        const names = new Set(activeRuntime.toolNames);
        const missing = [...BUILTIN_BRIDGE_TOOL_NAMES].filter((name) => !names.has(name));
        if (missing.length > 0) {
          return { ok: false, toolCount: 0, error: `bridge catalog is missing ${missing.join(", ")}` };
        }
        return { ok: true, toolCount: activeRuntime.describe().toolCount };
      } catch (error) {
        return { ok: false, toolCount: 0, error: error instanceof Error ? error.message : String(error) };
      }
    };

    const failAllParks = (message: string): void => {
      activeRuntime.failAllParks(message);
    };

    const stop = async (): Promise<void> => {
      if (stopping) return;
      stopping = true;
      failAllParks("Pi tool bridge stopped.");
      await activeRuntime.close().catch(() => undefined);
      await leanHome?.catch(() => undefined);
      try {
        await rm(configDir, { recursive: true, force: true });
      } catch {
        // Best effort.
      }
    };

    return {
      configDir,
      url,
      stop,
      stageLeanHome: () => {
        if (stopping) return Promise.reject(new Error("The Pi bridge is stopping."));
        leanHome ??= stageLeanHome(configDir, port, token).catch((error) => {
          leanHome = undefined;
          throw error;
        });
        return leanHome.then((profile) => {
          if (stopping) throw new Error("The Pi bridge is stopping.");
          return profile;
        });
      },
      setTools: (tools, toolOptions) => {
        if (!Array.isArray(tools)) {
          // Keep an unusable catalog visible to health/describe instead of
          // letting tools/list fail with a JSON-RPC error.
          catalogError = "Cannot read properties of undefined (reading 'map')";
          leanDiscovery = false;
          activeRuntime.setTools([]);
          activeRuntime.setExtraTools([]);
          return;
        }
        catalogError = undefined;
        leanDiscovery = toolOptions?.lean === true;
        activeRuntime.setTools(tools);
        activeRuntime.setExtraTools(extraTools());
      },
      setParkHandler: (handler) => activeRuntime.setParkHandler(handler),
      completePark: (callId, result) =>
        activeRuntime.completePark(callId, {
          ...result,
          text: truncate(result.text, MAX_BRIDGED_RESULT_CHARS),
        }),
      hasUnfetchedResult: (callId) => activeRuntime.hasUnfetchedResult(callId),
      failAllParks,
      discardParks: (callIds) => activeRuntime.discardParks(callIds),
      reapIdleSessions: () => activeRuntime.reapIdleSessions(),
      health: catalogHealth,
      describe: () => {
        const described = activeRuntime.describe();
        const health = catalogHealth();
        return {
          configDir,
          url,
          toolCount: health.ok ? described.toolCount : 0,
          toolsListed: described.toolsListed,
          ...(health.error === undefined ? {} : { catalogError: health.error }),
          pendingResults: described.pendingResults,
          waitingPolls: described.waitingPolls,
          listening: described.listening,
        };
      },
    };
  } catch {
    try {
      await runtime?.close().catch(() => undefined);
    } catch {
      // Best effort.
    }
    if (configDir) {
      try {
        await rm(configDir, { recursive: true, force: true });
      } catch {
        // Best effort.
      }
    }
    return undefined;
  }
}
