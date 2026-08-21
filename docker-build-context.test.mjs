import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Docker-Image enthält das Kreditraten-Migrationsmodul", () => {
  const dockerfile = readFileSync(new URL("./Dockerfile", import.meta.url), "utf8");
  assert.match(dockerfile, /^COPY loan-bank-match\.mjs \.\/$/m);
  assert.match(dockerfile, /^COPY bank-account-sync\.mjs \.\/$/m);
});
