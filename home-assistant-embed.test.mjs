import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Home Assistant origin is allowed while arbitrary iframe origins stay blocked", async () => {
  const [server, compose] = await Promise.all([
    readFile(new URL("./docker-server.mjs", import.meta.url), "utf8"),
    readFile(new URL("./docker-compose.yml", import.meta.url), "utf8"),
  ]);
  assert.match(server, /frame-ancestors 'self'/);
  assert.match(server, /HOME_ASSISTANT_ORIGIN/);
  assert.doesNotMatch(server, /X-Frame-Options", "DENY/);
  assert.match(compose, /HOME_ASSISTANT_ORIGIN.*192\.168\.0\.127:8123/);
});
