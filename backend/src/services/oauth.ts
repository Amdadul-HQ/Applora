import { config } from "../config.js";
import { pkceChallenge, randomToken } from "../lib/crypto.js";
import { badRequest, notConfigured } from "../lib/errors.js";
import { fetchJson } from "../lib/http.js";
import { appUrl } from "../lib/auth.js";
import { redis } from "../queues.js";

export type OAuthProviderId = "google" | "microsoft" | "linkedin" | "x";

export type OAuthTokens = { accessToken: string; refreshToken: string | null; expiresAt: number | null; scope?: string };
export type OAuthProfile = { id: string; email: string | null; name: string | null; handle: string | null; raw: Record<string, unknown> };

type ProviderDef = {
  label: string;
  kind: "mail" | "social";
  clientId: () => string | undefined;
  clientSecret: () => string | undefined;
  authorizeUrl: string;
  tokenUrl: string;
  scopes: string[];
  pkce: boolean;
  extraAuthParams?: Record<string, string>;
  /** X wants client credentials in a Basic header; the others take them in the body. */
  basicAuth?: boolean;
  profile(accessToken: string): Promise<OAuthProfile>;
};

export const OAUTH: Record<OAuthProviderId, ProviderDef> = {
  google: {
    label: "Gmail",
    kind: "mail",
    clientId: () => config.GOOGLE_CLIENT_ID,
    clientSecret: () => config.GOOGLE_CLIENT_SECRET,
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    // gmail.send is a "sensitive" scope: Google verification is needed before launch, no CASA audit.
    scopes: ["openid", "email", "profile", "https://www.googleapis.com/auth/gmail.send"],
    pkce: true,
    extraAuthParams: { access_type: "offline", prompt: "consent", include_granted_scopes: "true" },
    async profile(token) {
      const p = await fetchJson<{ sub: string; email: string; name?: string }>("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { Authorization: `Bearer ${token}` },
      });
      return { id: p.sub, email: p.email, name: p.name ?? null, handle: p.email, raw: p };
    },
  },
  microsoft: {
    label: "Outlook",
    kind: "mail",
    clientId: () => config.MICROSOFT_CLIENT_ID,
    clientSecret: () => config.MICROSOFT_CLIENT_SECRET,
    authorizeUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scopes: ["openid", "email", "profile", "offline_access", "User.Read", "Mail.Send"],
    pkce: true,
    async profile(token) {
      const p = await fetchJson<{ id: string; mail?: string; userPrincipalName?: string; displayName?: string }>(
        "https://graph.microsoft.com/v1.0/me",
        { headers: { Authorization: `Bearer ${token}` } },
      );
      const email = p.mail ?? p.userPrincipalName ?? null;
      return { id: p.id, email, name: p.displayName ?? null, handle: email, raw: p };
    },
  },
  linkedin: {
    label: "LinkedIn",
    kind: "social",
    clientId: () => config.LINKEDIN_CLIENT_ID,
    clientSecret: () => config.LINKEDIN_CLIENT_SECRET,
    authorizeUrl: "https://www.linkedin.com/oauth/v2/authorization",
    tokenUrl: "https://www.linkedin.com/oauth/v2/accessToken",
    // Only these scopes are open without LinkedIn partner approval.
    scopes: ["openid", "profile", "email"],
    pkce: false,
    async profile(token) {
      const p = await fetchJson<{ sub: string; email?: string; name?: string; picture?: string }>("https://api.linkedin.com/v2/userinfo", {
        headers: { Authorization: `Bearer ${token}` },
      });
      return { id: p.sub, email: p.email ?? null, name: p.name ?? null, handle: p.name ?? null, raw: p };
    },
  },
  x: {
    label: "X (Twitter)",
    kind: "social",
    clientId: () => config.X_CLIENT_ID,
    clientSecret: () => config.X_CLIENT_SECRET,
    authorizeUrl: "https://x.com/i/oauth2/authorize",
    tokenUrl: "https://api.x.com/2/oauth2/token",
    scopes: ["tweet.read", "users.read", "offline.access"],
    pkce: true,
    basicAuth: true,
    async profile(token) {
      const p = await fetchJson<{ data: { id: string; name: string; username: string } }>("https://api.x.com/2/users/me", {
        headers: { Authorization: `Bearer ${token}` },
      });
      return { id: p.data.id, email: null, name: p.data.name, handle: `@${p.data.username}`, raw: p.data };
    },
  },
};

export const isOAuthProvider = (p: string): p is OAuthProviderId => p in OAUTH;
export const oauthConfigured = (p: OAuthProviderId) => Boolean(OAUTH[p].clientId());
const redirectUri = (p: OAuthProviderId) => appUrl(`/api/oauth/${p}/callback`);

/** Builds the provider's consent URL and stores the state for 10 minutes. */
export async function startOAuth(provider: OAuthProviderId, userId: string): Promise<string> {
  const def = OAUTH[provider];
  const clientId = def.clientId();
  if (!clientId) throw notConfigured(`${def.label} isn't set up yet. Add its OAuth client ID and secret to backend/.env.`);
  const state = randomToken(24);
  const verifier = def.pkce ? randomToken(48) : null;
  await redis.set(`oauth:${state}`, JSON.stringify({ userId, provider, verifier }), "EX", 600);
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri(provider),
    scope: def.scopes.join(" "),
    state,
    ...def.extraAuthParams,
  });
  if (verifier) {
    params.set("code_challenge", pkceChallenge(verifier));
    params.set("code_challenge_method", "S256");
  }
  return `${def.authorizeUrl}?${params}`;
}

export async function consumeState(provider: OAuthProviderId, state: string) {
  const key = `oauth:${state}`;
  const raw = await redis.getdel(key);
  if (!raw) throw badRequest("This connection link expired. Please try again.");
  const data = JSON.parse(raw) as { userId: string; provider: string; verifier: string | null };
  if (data.provider !== provider) throw badRequest("Connection state mismatch.");
  return data;
}

async function tokenRequest(provider: OAuthProviderId, body: Record<string, string>): Promise<OAuthTokens> {
  const def = OAUTH[provider];
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };
  const form = new URLSearchParams(body);
  const secret = def.clientSecret();
  if (def.basicAuth && secret) {
    headers.Authorization = `Basic ${Buffer.from(`${def.clientId()}:${secret}`).toString("base64")}`;
    form.set("client_id", def.clientId()!);
  } else {
    form.set("client_id", def.clientId()!);
    if (secret) form.set("client_secret", secret);
  }
  const t = await fetchJson<{ access_token: string; refresh_token?: string; expires_in?: number; scope?: string }>(def.tokenUrl, {
    method: "POST",
    headers,
    body: form,
  });
  return {
    accessToken: t.access_token,
    refreshToken: t.refresh_token ?? body.refresh_token ?? null,
    expiresAt: t.expires_in ? Date.now() + t.expires_in * 1000 : null,
    scope: t.scope,
  };
}

export const exchangeCode = (provider: OAuthProviderId, code: string, verifier: string | null) =>
  tokenRequest(provider, {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri(provider),
    ...(verifier ? { code_verifier: verifier } : {}),
  });

export const refreshTokens = (provider: OAuthProviderId, refreshToken: string) =>
  tokenRequest(provider, { grant_type: "refresh_token", refresh_token: refreshToken });
