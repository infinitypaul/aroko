import { AsyncLocalStorage } from "node:async_hooks";
import type { RemoteMcpScope } from "@pairmesh/mcp/server";

export interface AuthContext {
  subject: string;
  grantId: string;
  scopes: RemoteMcpScope[];
  clientId: string;
}

export const authContext = new AsyncLocalStorage<AuthContext>();

export function getAuthContext(): AuthContext {
  const value = authContext.getStore();
  if (!value) {
    throw new Error("unauthorized");
  }
  return value;
}
