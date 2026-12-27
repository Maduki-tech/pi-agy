#!/usr/bin/env node
// Fake `agy acp` for pi-agy driver tests. Logs frames and args to FAKE_ACP_LOG.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const logPath = process.env.FAKE_ACP_LOG;
const log = (entry) => {
  if (logPath) appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
};
const agentArgs = process.argv.slice(2);
const logFileArg = agentArgs.indexOf("--log-file");
const agyLogFile = logFileArg >= 0 ? agentArgs[logFileArg + 1] : undefined;
log({
  event: "start",
  args: agentArgs,
  env: {
    autoUpdate: process.env.AGY_CLI_DISABLE_AUTO_UPDATE,
    autoCompact: process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE,
  },
});
const pendingPromptIds = new Set();

let nextServerId = 500;
const pendingServer = new Map();
let mcpServer;
const configOptions = [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "fake-model",
    options: [
      { value: "fake-model", name: "Fake Model" },
      { value: "fake-other", name: "Fake Other" },
    ],
  },
  {
    id: "thought_level",
    name: "Thinking Level",
    category: "thought_level",
    type: "select",
    currentValue: "low",
    options: [
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
    ],
  },
];
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const sendResult = (id, result) => send({ jsonrpc: "2.0", id, result });
const sendError = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });
const sendUpdate = (sessionId, update) => send({
  jsonrpc: "2.0",
  method: "session/update",
  params: { sessionId, update },
});
const askServer = (method, params) => new Promise((resolve) => {
  const id = nextServerId++;
  pendingServer.set(id, resolve);
  send({ jsonrpc: "2.0", id, method, params });
});

const sessionPayload = (sessionId) => ({
  sessionId,
  models: {
    availableModels: [
      { modelId: "fake-model-low", name: "Fake Model (Low)" },
      { modelId: "fake-model-high", name: "Fake Model (High)" },
    ],
  },
  modes: { currentModeId: "default", availableModes: [{ id: "default" }, { id: "plan" }] },
  configOptions,
});

async function answerPrompt(id, params) {
  const sessionId = params.sessionId;
  const text = (params.prompt ?? []).map((block) => block.text ?? "").join("");
  if (text.includes("CALL_TOOL")) {
    // Call one bridged Pi tool, then end the turn without polling.
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
    const client = new Client({ name: "fake-acp", version: "1" }, { capabilities: {} });
    await client.connect(new StreamableHTTPClientTransport(new URL(mcpServer.url), {
      requestInit: { headers: Object.fromEntries(mcpServer.headers.map(({ name, value }) => [name, value])) },
    }));
    log({ event: "tool_result", result: await client.callTool({ name: "read", arguments: {} }) });
    await client.close();
  }
  if (text.includes("SILENT_RETRY")) {
    const failure = text.includes("503")
      ? "transport error (Unavailable, HTTP 503): No capacity available"
      : "transport error (ResourceExhausted, HTTP 429): quota exhausted";
    if (agyLogFile) {
      appendFileSync(
        agyLogFile,
        `I1227 10:55:31.153570       1 run.go:308] Run: attempt ${text.includes("503") ? 6 : 3} failed (${failure}), retrying in 4s\n`,
      );
    }
    return; // Silent: the driver must cancel from the log watch.
  }
  if (text.includes("PERMISSION_DENY")) {
    sendUpdate(sessionId, { sessionUpdate: "tool_call", toolCallId: "t1", name: "run_command", title: "printf x", status: "in_progress" });
    const outcome = await askServer("session/request_permission", {
      sessionId,
      toolCall: { toolCallId: "t1", name: "run_command", title: "printf x", kind: "execute", status: "pending" },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
    log({ event: "permission", response: outcome });
    sendUpdate(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      status: "failed",
      rawOutput: "permission check failed for unsupported: Permission denied. Matches user-configured deny rule.",
    });
    pendingPromptIds.delete(id);
    sendResult(id, { stopReason: "end_turn" });
    return;
  }
  sendUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ACP " } });
  sendUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } });
  pendingPromptIds.delete(id);
  sendResult(id, {
    stopReason: "end_turn",
    usage: {
      inputTokens: 100,
      outputTokens: 20,
      cachedReadTokens: 30,
      cachedWriteTokens: 0,
      thoughtTokens: 5,
      totalTokens: 150,
    },
  });
}

const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = message;
  if (method === undefined && id !== undefined) {
    const resolve = pendingServer.get(id);
    if (resolve) {
      pendingServer.delete(id);
      resolve(message.result ?? { error: message.error });
    }
    return;
  }
  log({ event: "request", method, params });
  if (method === "initialize") {
    sendResult(id, {
      protocolVersion: 1,
      agentInfo: { name: "Fake agy ACP", version: "1.6.1" },
      agentCapabilities: { loadSession: true, mcpCapabilities: { http: true }, sessionCapabilities: { close: {} } },
      authMethods: [{ id: "oauth-personal", name: "Continue with Google" }],
    });
    return;
  }
  if (method === "session/new") {
    mcpServer = params.mcpServers?.[0];
    sendResult(id, sessionPayload("fake-new-session"));
    return;
  }
  if (method === "session/load") {
    const sessionId = String(params.sessionId ?? "fake-loaded-session");
    sendResult(id, sessionPayload(sessionId));
    return;
  }
  if (method === "session/set_config_option") {
    for (const option of configOptions) {
      if (option.id === params.configId) option.currentValue = params.value;
    }
    sendResult(id, { configOptions });
    return;
  }
  if (method === "session/prompt") {
    pendingPromptIds.add(id);
    void answerPrompt(id, params);
    return;
  }
  if (method === "session/cancel") {
    for (const pending of pendingPromptIds) sendResult(pending, { stopReason: "cancelled" });
    pendingPromptIds.clear();
    return;
  }
  if (method === "session/close") {
    sendResult(id, {});
    return;
  }
  if (id !== undefined) sendError(id, -32601, `${method} not supported`);
});
