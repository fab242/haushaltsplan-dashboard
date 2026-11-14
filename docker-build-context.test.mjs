import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

test("Docker-Image enthält das Kreditraten-Migrationsmodul und das Unraid-Logo", () => {
  const dockerfile = readFileSync(new URL("./Dockerfile", import.meta.url), "utf8");
  const compose = readFileSync(new URL("./docker-compose.yml", import.meta.url), "utf8");
  assert.match(dockerfile, /^COPY loan-bank-match\.mjs \.\/$/m);
  assert.match(dockerfile, /^COPY bank-account-sync\.mjs \.\/$/m);
  assert.match(dockerfile, /net\.unraid\.docker\.icon="http:\/\/\[IP\]:\[PORT:7777\]\/dashboard\/unraid-icon\.png"/);
  assert.match(compose, /net\.unraid\.docker\.icon: "http:\/\/\[IP\]:\[PORT:7777\]\/dashboard\/unraid-icon\.png"/);
  assert.match(dockerfile, /^COPY public\/dashboard \.\/public\/dashboard$/m);
});

test("MCP und Home Assistant sind vollständig entfernt und Altcontainer werden bereinigt", () => {
  const server = readFileSync(new URL("./docker-server.mjs", import.meta.url), "utf8");
  const installer = readFileSync(new URL("./install-unraid.sh", import.meta.url), "utf8");
  const settings = readFileSync(new URL("./config/settings.example.json", import.meta.url), "utf8");
  assert.equal(existsSync(new URL("./mcp-server.mjs", import.meta.url)), false);
  assert.equal(existsSync(new URL("./home-assistant-events.mjs", import.meta.url)), false);
  assert.equal(existsSync(new URL("./home-assistant-summary.mjs", import.meta.url)), false);
  assert.doesNotMatch(server, /HomeAssistant|HOME_ASSISTANT_ORIGIN.*CONFIG_ENV_KEYS|Home-Assistant-Origin/);
  assert.equal((server.match(/HOME_ASSISTANT_ORIGIN/g) || []).length, 2);
  assert.doesNotMatch(settings, /HOME_ASSISTANT_ORIGIN/);
  assert.match(installer, /docker rm -f haushaltsplan-mcp/);
  assert.match(installer, /"\$SCRIPT_DIR\/mcp-server\.mjs"/);
  assert.match(installer, /"\$SCRIPT_DIR\/home-assistant-events\.mjs"/);
  assert.match(installer, /"\$SCRIPT_DIR\/home-assistant-summary\.mjs"/);
  assert.match(installer, /up -d --force-recreate --remove-orphans/);
});
