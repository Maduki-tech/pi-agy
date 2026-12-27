/**
 * Live probe: do bridged MCP tool results larger than ~10 KB reach the model
 * intact? `pi-agy-tether` measured on agy 1.5.30/1.6.x that tool results over
 * 10,240 bytes are replaced by a link to a file the model may not open. This probe
 * checks whether our own loopback MCP bridge path (stream-json engine, the
 * provider default) hits the same cap.
 *
 * Opt-in, spends real inference turns. Usage: `npm run test:result-cap`
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import * as os from "node:os";
import * as path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";

import { AgyProviderDriver } from "../extensions/lib/provider-driver.js";
import { buildProviderPermissionSettings } from "../extensions/lib/provider.js";
import { startMcpBridge } from "../extensions/lib/provider-mcp.js";
import { bridgeToolsFingerprint, type BridgeToolDef } from "../extensions/lib/provider-tools.js";
import { discoverLiveModel } from "./live-model.js";

const dir = await mkdtemp(path.join(os.tmpdir(), "pi-agy-live-result-cap-"));
const driver = new AgyProviderDriver({ idleMs: 60_000 });
const bridge = await startMcpBridge(dir, { idleSweep: "manual" });
if (!bridge) throw new Error("bridge did not start");

const controller = new AbortController();
const timeoutMs = 180_000;
const nonce = randomBytes(8).toString("hex");
const SIZES = process.argv[2] ? [Number(process.argv[2])] : [8192, 20480];

const probeTool: BridgeToolDef = {
  name: "probe_sized",
  piName: "probe_sized",
  description:
    "Return a deterministic text result of the requested size. Call it exactly once when asked; it has no side effects.",
  inputSchema: {
    type: "object",
    properties: { size: { type: "integer", description: "Result size in characters." } },
    required: ["size"],
  },
};

bridge.setTools([probeTool]);
bridge.setParkHandler((park) => driver.notifyPark(park));

const results: Array<Record<string, unknown>> = [];
try {
  const modelId = await discoverLiveModel(dir, controller.signal, timeoutMs);
  const settingsJson = buildProviderPermissionSettings();
  const profile = {
    dir,
    fullModel: modelId,
    skipPermissions: true,
    bridgeDir: bridge.configDir,
    bridgeTools: bridgeToolsFingerprint([probeTool]),
    settingsJson,
  };

  for (const size of SIZES) {
    const head = `HEAD-${nonce} `;
    const tail = ` END-${nonce}`;
    const body = "x".repeat(Math.max(0, size - head.length - tail.length));
    const payload = head + body + tail;
    const tailMarker = tail.trim();

    const parked = await driver.turn(profile, {
      prompt:
        `Call probe_sized once with {"size": ${size}}. Do not call any other Pi tool. ` +
        "If its result arrives in pages, use bridge_read_result to read every page until the end of the result. " +
        "Then reply with ONLY its exact last 40 characters, verbatim, " +
        "and then on a second line the exact total number of characters in the complete result.",
      signal: controller.signal,
      timeoutMs,
    });
    if (parked.kind !== "parked") {
      results.push({ size, error: `unexpected turn kind: ${parked.kind}` });
      continue;
    }
    const park = parked.parks[0];
    bridge.completePark(park.callId, { text: payload, isError: false });
    const done = await driver.continueTurn({ signal: controller.signal, timeoutMs });
    const text = done.kind === "done" ? done.outcome.text.trim() : `non-done: ${done.kind}`;
    const sawTailMarker = text.includes(tailMarker) || text.includes(nonce);
    results.push({
      size,
      deliveredBytes: Buffer.byteLength(payload),
      args: park.args,
      sawTailMarker,
      reply: text.slice(0, 300),
    });
    assert.ok(sawTailMarker, `the model did not receive the ${size}-byte result's tail marker: ${text.slice(0, 200)}`);
    assert.match(text, new RegExp(`\\b${size}\\b`), `the model did not see all ${size} bytes`);
  }
  console.log(JSON.stringify({ modelId, nonce, results }, null, 2));
} finally {
  await driver.close();
  await bridge.stop();
  await rm(dir, { recursive: true, force: true });
}
