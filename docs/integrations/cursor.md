# Cursor

## Setup

```bash
npm install -g @arokodev/cli
aroko init
aroko cursor setup --write
aroko start
```

Open the project in Cursor so the Aroko MCP server loads (`mcpServers.aroko`).

### Same-host multi-project

If two Aroko projects run under one OS user, give each an isolated home before setup:

```bash
export AROKO_HOME=/path/to/isolated-home
aroko cursor setup --write
```

## What you can do

- Ask a peer’s agent to inspect their project (`pairmesh_ask` / `pairmesh_list_peers`)
- Follow progress (`pairmesh_wait_for_*` / status tools)
- Request a structured change proposal

Proposal generation is read-oriented. Applying a change is a separate step that
requires the receiver’s approval in their local Inbox (`aroko open`). There is
no MCP approve tool. Async “executing” responses include an `actionId` for polling.

## Compatibility

Cursor support depends on the Cursor CLI / ACP features available on your
machine. Run `aroko doctor` if setup looks wrong.
