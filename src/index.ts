#!/usr/bin/env node
// Entrada local: Claude Code o Claude Desktop lanzan este proceso y hablan por stdio.
// serveStdio atiende tanto el protocolo 2026-07-28 como los de 2025.
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createServer, LIMITES_LOCAL } from "./server.js";
import { agregarIntermedios } from "./certificados.js";

agregarIntermedios();

serveStdio(() => createServer(LIMITES_LOCAL));
