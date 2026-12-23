"""
_common.py

Shared constants and helpers for built-in MCP servers.
"""

MAX_OUTPUT_CHARS = 10_000
MAX_READ_CHARS = 20_000
SHELL_TIMEOUT = 60
PYTHON_TIMEOUT = 30
SEARCH_TIMEOUT = 30


def truncate(text: str, limit: int = MAX_OUTPUT_CHARS) -> str:
    """Truncate text to *limit* characters with a suffix note."""
    if not isinstance(text, str):
        # Tool output is occasionally None or a non-string; len(None) would
        # raise. Coerce so this shared helper never crashes a tool response.
        text = "" if text is None else str(text)
    if len(text) > limit:
        return text[:limit] + f"\n... (truncated, {len(text)} chars total)"
    return text


def patch_mcp_server_decorators(server_cls, types_mod) -> None:
    """Backfill @server.list_tools() and @server.call_tool() for mcp 2.0 Server."""
    if not hasattr(server_cls, "list_tools"):
        params_cls = getattr(types_mod, "PaginatedRequestParams", types_mod.RequestParams)

        def _list_tools_decorator(self):
            def decorator(func):
                async def _handle(ctx, params):
                    tools = await func()
                    return types_mod.ListToolsResult(tools=tools)

                self.add_request_handler("tools/list", params_cls, _handle)
                return func

            return decorator

        server_cls.list_tools = _list_tools_decorator

    if not hasattr(server_cls, "call_tool"):
        def _call_tool_decorator(self):
            def decorator(func):
                async def _handle(ctx, params):
                    res = await func(params.name, params.arguments or {})
                    return types_mod.CallToolResult(content=res)

                self.add_request_handler("tools/call", types_mod.CallToolRequestParams, _handle)
                return func

            return decorator

        server_cls.call_tool = _call_tool_decorator
