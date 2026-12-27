import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { agyChildEnv, agyCommand } from "../extensions/lib/agy-env.js";

describe("agy child environment", () => {
  it("disables auto-update without overriding caller values", () => {
    assert.equal(agyChildEnv({}).AGY_CLI_DISABLE_AUTO_UPDATE, "true");
    assert.equal(agyChildEnv({}).AGY_CLI_AUTO_COMPACT_OVERRIDE, undefined);
    assert.equal(
      agyChildEnv({ AGY_CLI_DISABLE_AUTO_UPDATE: "false" }).AGY_CLI_DISABLE_AUTO_UPDATE,
      "false",
    );
  });

  it("raises provider compaction threshold unless the caller set one", () => {
    assert.equal(agyChildEnv({}, { autoCompact: true }).AGY_CLI_AUTO_COMPACT_OVERRIDE, "99%");
    assert.equal(
      agyChildEnv({ AGY_CLI_AUTO_COMPACT_OVERRIDE: "700000" }, { autoCompact: true })
        .AGY_CLI_AUTO_COMPACT_OVERRIDE,
      "700000",
    );
  });

  it("does not mutate the base environment", () => {
    const base = { PATH: "/bin" };
    const env = agyChildEnv(base);
    assert.deepEqual(base, { PATH: "/bin" });
    assert.notEqual(env, base);
    assert.equal(env.PATH, "/bin");
  });
});

describe("agy executable resolution", () => {
  it("uses PATH by default and honors explicit binary overrides", () => {
    assert.equal(agyCommand({}), "agy");
    assert.equal(agyCommand({ PATH: "/bin" }), "agy");
    assert.equal(agyCommand({ AGY_BINARY: "/opt/agy-copy/agy" }), "/opt/agy-copy/agy");
    assert.equal(
      agyCommand({ AGY_BINARY: "/from/agy-binary", PI_AGY_COMMAND: "/from/pi-setting" }),
      "/from/pi-setting",
    );
    assert.equal(agyCommand({ AGY_BINARY: "   " }), "agy");
    assert.equal(agyCommand({ PI_AGY_COMMAND: "", AGY_BINARY: "/opt/agy" }), "/opt/agy");
  });
});
