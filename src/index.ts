#!/usr/bin/env node
// Entrada local: Claude Code o Claude Desktop lanzan este proceso y hablan por stdio.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer, LIMITES_LOCAL } from "./server.js";

await createServer(LIMITES_LOCAL).connect(new StdioServerTransport());
