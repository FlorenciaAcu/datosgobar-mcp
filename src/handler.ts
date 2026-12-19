// Entrada remota: un endpoint HTTP (Streamable HTTP) que se conecta pegando una URL.
// createMcpHandler arma un servidor nuevo por pedido y atiende las dos versiones del protocolo:
// la de 2026-07-28 (la que usa claude.ai primero) y las de 2025, sin sesiones. Las herramientas son de
// solo lectura y no guardan estado, así que funciona en funciones serverless sin memoria compartida.
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createServer, LIMITES_REMOTO } from "./server.js";

const handler = createMcpHandler(
  ({ requestInfo }) => {
    // Cloudflare informa el país de quien hace la consulta; datos.gob.ar responde distinto fuera de Argentina.
    const paisCliente = (requestInfo as (Request & { cf?: { country?: string } }) | undefined)?.cf?.country;
    return createServer({ ...LIMITES_REMOTO, paisCliente });
  },
  { responseMode: "json" },
);

export function handleMcpRequest(request: Request): Promise<Response> {
  return handler.fetch(request);
}
