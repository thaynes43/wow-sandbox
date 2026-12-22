import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { Database } from "@wow/db";
import { mcpResource, protectedResourceMetadataUrl, validateAccessToken } from "@wow/oauth";
import { mcpLog } from "./log.js";

// The only way into /mcp: a bearer token issued by the site's authorization
// server (the web app), checked against the shared database on every request.
// The user comes from the token, never from tool arguments. Removal from the
// Authentik group revokes the user's tokens, and the next request fails here.
//
//   missing, unknown, revoked, expired or wrong-audience token -> 401 with a
//     WWW-Authenticate header pointing at the resource metadata, so the client
//     starts OAuth;
//   valid token without the `read` scope -> 403.

export const REQUIRED_SCOPES = ["read"];

export interface McpUser {
  userId: string;
}

function bearerToken(req: Request): string | undefined {
  const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "");
  return match?.[1]?.trim();
}

export function bearerAuth(db: Database): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    void (async () => {
      const challenge = `Bearer resource_metadata="${protectedResourceMetadataUrl()}"`;
      const token = bearerToken(req);
      if (!token) {
        mcpLog("auth_rejected", { reason: "no_bearer" });
        res.status(401).set("WWW-Authenticate", challenge).json({ error: "invalid_token", error_description: "Bearer token required" });
        return;
      }
      const result = await validateAccessToken(db, token, REQUIRED_SCOPES);
      if (!result.ok) {
        mcpLog("auth_rejected", { reason: result.error });
        if (result.error === "insufficient_scope") {
          res
            .status(403)
            .set("WWW-Authenticate", `Bearer error="insufficient_scope", scope="read", resource_metadata="${protectedResourceMetadataUrl()}"`)
            .json({ error: "insufficient_scope" });
          return;
        }
        res
          .status(401)
          .set("WWW-Authenticate", `Bearer error="invalid_token", resource_metadata="${protectedResourceMetadataUrl()}"`)
          .json({ error: "invalid_token", error_description: result.error });
        return;
      }
      const user: McpUser = { userId: result.userId };
      (req as Request & { auth?: AuthInfo }).auth = {
        token,
        clientId: result.clientId,
        scopes: result.scopes,
        resource: new URL(mcpResource()),
        extra: { user },
      };
      next();
    })().catch(next);
  };
}
