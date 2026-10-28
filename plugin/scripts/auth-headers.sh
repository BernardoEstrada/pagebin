#!/bin/sh
# Headers for the Pagebin MCP server (run by Claude Code as a headersHelper).
#
# If ~/.config/pagebin/token exists, send its contents as a Bearer token.
# Otherwise send no Authorization header, so Claude Code runs the OAuth sign-in.
#
# The token lives in a file because Claude Code doesn't pass token-like
# environment variables (such as PAGEBIN_TOKEN) to this script.
TOKEN_FILE="$HOME/.config/pagebin/token"
TOKEN=""
[ -r "$TOKEN_FILE" ] && TOKEN=$(tr -d '[:space:]' < "$TOKEN_FILE")

if [ -n "$TOKEN" ]; then
  printf '{"Authorization":"Bearer %s"}\n' "$TOKEN"
else
  echo '{}'
fi
