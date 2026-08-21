import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { HomeAssistantEventHub } from "./home-assistant-events.mjs";

test("Home Assistant event hub pushes updates and removes closed clients", () => {
  const request = new EventEmitter();
  const response = new EventEmitter();
  const writes = [];
  response.destroyed = false;
  response.writeHead = (status, headers) => {
    assert.equal(status, 200);
    assert.equal(headers["Content-Type"], "text/event-stream; charset=utf-8");
  };
  response.write = (chunk) => writes.push(chunk);
  response.end = () => {};

  const hub = new HomeAssistantEventHub({ heartbeatMs: 60_000 });
  hub.subscribe(request, response);
  hub.notify("data");

  assert.match(writes.join(""), /event: ready/);
  assert.match(writes.join(""), /event: update/);
  assert.match(writes.join(""), /"reason":"data"/);
  assert.equal(hub.subscribers.size, 1);

  request.emit("close");
  assert.equal(hub.subscribers.size, 0);
});
