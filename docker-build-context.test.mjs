import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Docker-Image enthält das Kreditraten-Migrationsmodul und das Unraid-Logo", () => {
  const dockerfile = readFileSync(new URL("./Dockerfile", import.meta.url), "utf8");
  const compose = readFileSync(new URL("./docker-compose.yml", import.meta.url), "utf8");
  assert.match(dockerfile, /^COPY loan-bank-match\.mjs \.\/$/m);
  assert.match(dockerfile, /^COPY bank-account-sync\.mjs \.\/$/m);
  assert.match(dockerfile, /net\.unraid\.docker\.icon="http:\/\/\[IP\]:\[PORT:7777\]\/dashboard\/unraid-icon\.png"/);
  assert.match(compose, /net\.unraid\.docker\.icon: "http:\/\/\[IP\]:\[PORT:7777\]\/dashboard\/unraid-icon\.png"/);
  assert.match(dockerfile, /^COPY public\/dashboard \.\/public\/dashboard$/m);
});
