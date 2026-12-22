import express, { type NextFunction, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Database } from "@wow/db";
import { bearerAuth } from "./auth.js";
import { mcpLog } from "./log.js";
import { createMcpServer } from "./server.js";

// GET /healthz and the Streamable HTTP transport at /mcp, stateless: each POST
// gets a fresh server and transport, so any replica can answer any request and
// there are no sessions to lose on a restart. The web app serves /oauth/* and
// /.well-known/*; the ingress routes only /mcp here.

// Buffered before the token check, so keep it small.
const MAX_BODY = "64kb";

export function buildApp(db: Database): express.Express {
  const app = express();
  app.set("trust proxy", true);
  app.disable("x-powered-by");

  app.get("/healthz", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });

  app.use("/mcp", express.json({ limit: MAX_BODY }), bearerAuth(db));

  app.post("/mcp", async (req: Request, res: Response) => {
    const server = createMcpServer(db);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      mcpLog("request_failed", { error: error instanceof Error ? error.name : "unknown" });
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
      }
    }
  });

  // Stateless: no server-initiated stream and no session to delete.
  const notAllowed = (_req: Request, res: Response): void => {
    res
      .status(405)
      .set("Allow", "POST")
      .json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
  };
  app.get("/mcp", notAllowed);
  app.delete("/mcp", notAllowed);

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = (error as { status?: number }).status;
    if (status === 413 || status === 400) {
      res.status(status).json({ jsonrpc: "2.0", error: { code: -32700, message: "Bad request body" }, id: null });
      return;
    }
    mcpLog("request_failed", { error: error instanceof Error ? error.name : "unknown" });
    res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
  });

  return app;
}
