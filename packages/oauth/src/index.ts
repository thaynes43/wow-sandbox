// @wow/oauth: the site's OAuth 2.1 authorization server for MCP clients
// (ADR-002). Site-wide: it knows nothing about any tool section. The web app
// mounts the endpoints; the MCP server only calls validateAccessToken.

export {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  AUTHORIZATION_TTL_SECONDS,
  CODE_TTL_SECONDS,
  SUPPORTED_SCOPES,
  DEFAULT_SCOPES,
  SCOPE_DESCRIPTIONS,
  issuerOrigin,
  mcpResource,
  resourceMatches,
  type SupportedScope,
} from "./config.js";
export { authorizationServerMetadata, protectedResourceMetadata, protectedResourceMetadataUrl } from "./metadata.js";
export { OAuthError, type OAuthErrorCode } from "./errors.js";
export {
  registerClient,
  getClient,
  authenticateClient,
  resolveAuthorizationClient,
  redirectUriMatches,
  validateAuthorizationParams,
  createAuthorizationTransaction,
  getConsentView,
  grantConsent,
  denyConsent,
  exchangeAuthorizationCode,
  exchangeRefreshToken,
  revoke,
  type AccessCheck,
  type TokenResponse,
  type ClientRegistrationRequest,
  type RegisteredClient,
  type AuthorizationParams,
  type ValidatedAuthorization,
  type ConsentView,
} from "./provider.js";
export { CLIENT_UNUSED_DAYS, pruneSignIns, type PruneResult } from "./prune.js";
export { validateAccessToken, type ValidateResult, type TokenErrorCode } from "./validate.js";
