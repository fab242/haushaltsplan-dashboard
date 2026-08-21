export class HomeAssistantEventHub {
  constructor({ heartbeatMs = 25_000 } = {}) {
    this.heartbeatMs = heartbeatMs;
    this.subscribers = new Set();
  }

  subscribe(request, response) {
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-store, must-revalidate",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    response.write(`event: ready\ndata: ${JSON.stringify({ connected: true })}\n\n`);
    this.subscribers.add(response);

    const heartbeat = setInterval(() => {
      if (!response.destroyed) response.write(": heartbeat\n\n");
    }, this.heartbeatMs);
    heartbeat.unref?.();

    const remove = () => {
      clearInterval(heartbeat);
      this.subscribers.delete(response);
    };
    request.once("close", remove);
    response.once("close", remove);
  }

  notify(reason = "data") {
    const payload = `event: update\ndata: ${JSON.stringify({ reason, changedAt: new Date().toISOString() })}\n\n`;
    for (const response of this.subscribers) {
      if (response.destroyed) this.subscribers.delete(response);
      else response.write(payload);
    }
  }

  close() {
    for (const response of this.subscribers) response.end();
    this.subscribers.clear();
  }
}
