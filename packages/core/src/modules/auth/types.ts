export type AuthType = 'local-owner' | 'session' | 'pat' | 'oauth'

export type McpScope = 'mcp:read' | 'mcp:write'

export interface ActorContext {
  userId: string
  email: string | null
  displayName: string
  role: 'owner' | 'member'
  authType: AuthType
  scopes: string[]
  tokenId?: string
}

export const ALL_WEB_SCOPES = ['web:full', 'mcp:read', 'mcp:write'] as const
export const MCP_READ_SCOPES = ['mcp:read'] as const
export const MCP_WRITE_SCOPES = ['mcp:read', 'mcp:write'] as const
