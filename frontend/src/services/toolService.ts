import { apiDelete, apiGet, apiPost, apiPut } from '../utils/fetchInterceptor';

export interface ToolCallRequest {
  toolName: string;
  serverName?: string;
  arguments?: Record<string, any>;
}

export interface ToolCallResult {
  success: boolean;
  content?: Array<{
    type: string;
    text?: string;
    [key: string]: any;
  }>;
  error?: string;
  message?: string;
}

/**
 * Call a MCP tool via the call_tool API
 */
export const callTool = async (
  request: ToolCallRequest,
  server?: string,
  routeKey?: string,
): Promise<ToolCallResult> => {
  try {
    // Construct the URL with optional server parameter
    // URL-encode server and tool names to handle slashes in names (e.g., "com.atlassian/atlassian-mcp-server")
    const url = server
      ? `/tools/${encodeURIComponent(server)}/${encodeURIComponent(request.toolName)}`
      : '/tools/call';

    const targetServer = server || request.serverName;
    if (!server && !targetServer) {
      return {
        success: false,
        error: 'Server name is required',
      };
    }

    const payload = server
      ? request.arguments
      : {
          serverName: targetServer,
          toolName: request.toolName,
          arguments: request.arguments || {},
        };

    const response = await apiPost<any>(url, payload, {
      headers: {
        Authorization: `Bearer ${localStorage.getItem('mcphub_token')}`, // Add bearer auth for MCP routing
      },
    });

    if (response.success === false) {
      return {
        success: false,
        error: response.message || 'Tool call failed',
      };
    }

    // T20.7 (origin #1999): a tool reports its own failure as `isError` in a
    // successful HTTP response — surface it as a failure. And like
    // `mcphub call`, show the structured output when there are no content
    // blocks.
    const content = response?.content || [];

    return {
      success: response?.isError !== true,
      content:
        content.length === 0 && response?.structuredContent !== undefined
          ? [{ type: 'text', text: JSON.stringify(response.structuredContent) }]
          : content,
    };
  } catch (error) {
    console.error('Error calling tool', { toolName: request.toolName, server, error });
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error occurred',
    };
  }
};

/**
 * Toggle a tool's enabled state for a specific server
 */
export const toggleTool = async (
  serverName: string,
  toolName: string,
  enabled: boolean,
): Promise<{ success: boolean; error?: string }> => {
  try {
    // URL-encode server and tool names to handle slashes (e.g., "com.atlassian/atlassian-mcp-server")
    const response = await apiPost<any>(
      `/servers/${encodeURIComponent(serverName)}/tools/${encodeURIComponent(toolName)}/toggle`,
      { enabled },
      {
        headers: {
          Authorization: `Bearer ${localStorage.getItem('mcphub_token')}`,
        },
      },
    );

    return {
      success: response.success,
      error: response.success ? undefined : response.message,
    };
  } catch (error) {
    console.error('Error toggling tool', { serverName, toolName, enabled, error });
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error occurred',
    };
  }
};


/**
 * Set the server-level $smart pin for a tool (desktop extension: pinned
 * tools appear on the $smart / $smart/{group} endpoints next to the meta
 * tools and can be called directly).
 */
export const pinTool = async (
  serverName: string,
  toolName: string,
  pinned: boolean,
): Promise<{ success: boolean; error?: string }> => {
  try {
    const response = await apiPost<any>(
      `/servers/${encodeURIComponent(serverName)}/tools/${encodeURIComponent(toolName)}/pin`,
      { pinned },
      {
        headers: {
          Authorization: `Bearer ${localStorage.getItem('mcphub_token')}`,
        },
      },
    );
    return {
      success: response.success,
      error: response.success ? undefined : response.message,
    };
  } catch (error) {
    console.error('Error pinning tool', { serverName, toolName, pinned, error });
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error occurred',
    };
  }
};

/**
 * List server-level pinned tool names.
 */
export const listToolPins = async (serverName: string): Promise<string[]> => {
  try {
    const response = await apiGet<any>(
      `/servers/${encodeURIComponent(serverName)}/tools/pins`,
      {
        headers: {
          Authorization: `Bearer ${localStorage.getItem('mcphub_token')}`,
        },
      },
    );
    return Array.isArray(response?.data) ? response.data : [];
  } catch (error) {
    console.error('Error listing tool pins', { serverName, error });
    return [];
  }
};

/**
 * Update a tool's description for a specific server
 */
export const updateToolDescription = async (
  serverName: string,
  toolName: string,
  description: string,
): Promise<{ success: boolean; error?: string }> => {
  try {
    // URL-encode server and tool names to handle slashes (e.g., "com.atlassian/atlassian-mcp-server")
    const response = await apiPut<any>(
      `/servers/${encodeURIComponent(serverName)}/tools/${encodeURIComponent(toolName)}/description`,
      { description },
      {
        headers: {
          Authorization: `Bearer ${localStorage.getItem('mcphub_token')}`,
        },
      },
    );

    return {
      success: response.success,
      error: response.success ? undefined : response.message,
    };
  } catch (error) {
    console.error('Error updating tool description', { serverName, toolName, error });
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error occurred',
    };
  }
};

/**
 * Set the top-level input parameters of a tool that models do not see
 */
export const updateToolHiddenParams = async (
  serverName: string,
  toolName: string,
  hiddenParams: string[],
): Promise<{ success: boolean; error?: string; hiddenParams?: string[] }> => {
  try {
    const response = await apiPut<any>(
      `/servers/${encodeURIComponent(serverName)}/tools/${encodeURIComponent(toolName)}/hidden-params`,
      { hiddenParams },
      {
        headers: {
          Authorization: `Bearer ${localStorage.getItem('mcphub_token')}`,
        },
      },
    );

    return {
      success: response.success,
      error: response.success ? undefined : response.message,
      hiddenParams: response.data?.hiddenParams,
    };
  } catch (error) {
    console.error('Error updating tool hidden parameters', { serverName, toolName, error });
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error occurred',
    };
  }
};

/**
 * Set a tool's result-compression opt-out (origin #1627). `disable` true
 * skips compression for this tool; false inherits the global setting.
 */
export const updateToolResultCompression = async (
  serverName: string,
  toolName: string,
  disableResultCompression: boolean,
): Promise<{ success: boolean; error?: string; disableResultCompression?: boolean }> => {
  try {
    const response = await apiPut<any>(
      `/servers/${encodeURIComponent(serverName)}/tools/${encodeURIComponent(toolName)}/result-compression`,
      { disableResultCompression },
      {
        headers: {
          Authorization: `Bearer ${localStorage.getItem('mcphub_token')}`,
        },
      },
    );

    return {
      success: response.success,
      error: response.success ? undefined : response.message,
      disableResultCompression: response.data?.disableResultCompression,
    };
  } catch (error) {
    console.error('Error updating tool result compression', { serverName, toolName, error });
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error occurred',
    };
  }
};

/**
 * Reset a tool's description override for a specific server
 */
export const resetToolDescription = async (
  serverName: string,
  toolName: string,
): Promise<{ success: boolean; error?: string; description?: string }> => {
  try {
    const response = await apiDelete<any>(
      `/servers/${encodeURIComponent(serverName)}/tools/${encodeURIComponent(toolName)}/description`,
      {
        headers: {
          Authorization: `Bearer ${localStorage.getItem('mcphub_token')}`,
        },
      },
    );

    return {
      success: response.success,
      error: response.success ? undefined : response.message,
      description: response.data?.description,
    };
  } catch (error) {
    console.error('Error resetting tool description', { serverName, toolName, error });
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error occurred',
    };
  }
};

/**
 * Get a tool's tool-level tags (#1720 L2).
 */
export const getToolTags = async (serverName: string, toolName: string): Promise<string[]> => {
  try {
    const response = await apiGet<any>(
      `/servers/${encodeURIComponent(serverName)}/tools/${encodeURIComponent(toolName)}/tags`,
      {
        headers: {
          Authorization: `Bearer ${localStorage.getItem('mcphub_token')}`, // Add bearer auth for MCP routing
        },
      },
    );
    // get_server_tool_tags 返回 Vec<String> → transformTauriResponse 走「List commands」分支
    // → { success, data: string[], total, page, pageSize }
    return Array.isArray(response?.data) ? response.data : [];
  } catch (error) {
    console.error('Error loading tool tags', { serverName, toolName, error });
    return [];
  }
};

/**
 * Update a tool's tool-level tags (#1720 L2). Full replacement.
 */
export const updateToolTags = async (
  serverName: string,
  toolName: string,
  tags: string[],
): Promise<{ success: boolean; error?: string; tags?: string[] }> => {
  try {
    const response = await apiPut<any>(
      `/servers/${encodeURIComponent(serverName)}/tools/${encodeURIComponent(toolName)}/tags`,
      { tags },
      {
        headers: {
          Authorization: `Bearer ${localStorage.getItem('mcphub_token')}`, // Add bearer auth for MCP routing
        },
      },
    );

    return {
      success: response.success,
      error: response.success ? undefined : response.message,
      // 必须读 response.data?.tags（命令回显包在通用兜底的 data 里），不能读 response.tags。
      tags: response.data?.tags,
    };
  } catch (error) {
    console.error('Error updating tool tags', { serverName, toolName, error });
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error occurred',
    };
  }
};
