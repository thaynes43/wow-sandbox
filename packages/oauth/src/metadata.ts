import { SITE_NAME } from "@wow/site";
import { issuerOrigin, mcpResource, SUPPORTED_SCOPES } from "./config.js";

// Discovery documents MCP clients read before the flow: RFC 8414 for the
// authorization server, RFC 9728 for the protected resource. Same shapes as
// Cigar Journal's, which Claude, Codex and ChatGPT completed.

export function authorizationServerMetadata() {
  const origin = issuerOrigin();
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    scopes_supported: [...SUPPORTED_SCOPES],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic", "none"],
    revocation_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic", "none"],
    code_challenge_methods_supported: ["S256"],
  };
}

export function protectedResourceMetadata() {
  return {
    resource: mcpResource(),
    authorization_servers: [issuerOrigin()],
    scopes_supported: [...SUPPORTED_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: SITE_NAME,
  };
}

/** Where a 401 from /mcp points clients (RFC 9728 §5.1). */
export function protectedResourceMetadataUrl(): string {
  return `${issuerOrigin()}/.well-known/oauth-protected-resource/mcp`;
}
