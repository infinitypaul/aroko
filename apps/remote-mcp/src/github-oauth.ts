import { newSecret } from "./store.js";
import type { DurableRemoteMcpStore } from "./durable-store.js";

export interface GithubOAuthConfig {
  clientId: string;
  clientSecret: string;
  callbackPath?: string;
}

export function readGithubOAuthConfig(): GithubOAuthConfig | undefined {
  const clientId = process.env.GITHUB_OAUTH_CLIENT_ID?.trim();
  const clientSecret = process.env.GITHUB_OAUTH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return undefined;
  return { clientId, clientSecret };
}

const pendingStates = new Map<string, { createdAt: number }>();

export function beginGithubLogin(baseUrl: string, config: GithubOAuthConfig): string {
  const state = newSecret(16);
  pendingStates.set(state, { createdAt: Date.now() });
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", `${baseUrl}/oauth/github/callback`);
  url.searchParams.set("scope", "read:user");
  url.searchParams.set("state", state);
  return url.toString();
}

export async function completeGithubLogin(options: {
  baseUrl: string;
  config: GithubOAuthConfig;
  code: string;
  state: string;
  store: DurableRemoteMcpStore;
}): Promise<{ subject: string; login: string }> {
  const pending = pendingStates.get(options.state);
  pendingStates.delete(options.state);
  if (!pending || Date.now() - pending.createdAt > 10 * 60_000) {
    throw new Error("invalid_state");
  }
  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json"
    },
    body: JSON.stringify({
      client_id: options.config.clientId,
      client_secret: options.config.clientSecret,
      code: options.code,
      redirect_uri: `${options.baseUrl}/oauth/github/callback`
    })
  });
  const tokenJson = (await tokenRes.json()) as { access_token?: string; error?: string };
  if (!tokenJson.access_token) {
    throw new Error(tokenJson.error ?? "github_token_failed");
  }
  const userRes = await fetch("https://api.github.com/user", {
    headers: {
      authorization: `Bearer ${tokenJson.access_token}`,
      accept: "application/vnd.github+json",
      "user-agent": "aroko-remote-mcp"
    }
  });
  const user = (await userRes.json()) as { id?: number; login?: string };
  if (!user.id || !user.login) {
    throw new Error("github_user_failed");
  }
  const subject = options.store.upsertGithubUser({
    githubId: String(user.id),
    login: user.login
  });
  options.store.record({ type: "auth.github_login", subject, detail: user.login });
  return { subject, login: user.login };
}
