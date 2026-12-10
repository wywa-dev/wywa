import { createServer } from "node:http";

const HOST = "127.0.0.1";
const POST_PATH = "/post";

export async function startPostHandoff(token, compose) {
  let authority;
  const server = createServer(async (req, res) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "no-referrer");
    if (req.socket.remoteAddress !== HOST || req.headers.host !== authority ||
        req.method !== "GET" || req.url.split("?")[0] !== POST_PATH) {
      res.writeHead(404).end();
      return;
    }
    const query = new URLSearchParams(req.url.split("?", 2)[1]);
    const to = query.get("to");
    const preview = query.get("preview");
    if (query.get("token") !== token || (to !== "x" && to !== "bluesky")) {
      res.writeHead(404).end();
      return;
    }
    const { "sec-fetch-dest": dest, "sec-fetch-mode": mode, "sec-purpose": secPurpose, purpose } = req.headers;
    if ((dest !== undefined && dest !== "document") || (mode !== undefined && mode !== "navigate") ||
        secPurpose !== undefined || purpose !== undefined) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" })
        .end("Go back to the story and choose Copy card and open post.");
      return;
    }
    try {
      res.writeHead(302, { location: await compose(to, { preview }) }).end();
    } catch {
      res.writeHead(503).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, HOST, resolve);
  });
  server.unref();
  authority = `${HOST}:${server.address().port}`;
  return {
    port: server.address().port,
    close() {
      server.close();
      server.closeAllConnections?.();
    },
  };
}
