// Entrada remota: un endpoint HTTP (Streamable HTTP) que se conecta pegando una URL.
// Modo sin sesión: cada request crea su propio servidor. Las herramientas son de solo lectura
// y no guardan estado, así que funciona en funciones serverless sin memoria compartida.
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createServer, LIMITES_REMOTO } from "./server.js";

export async function handleMcpRequest(request: Request): Promise<Response> {
  if (request.method !== "POST") {
    // Sin sesiones no hay stream de notificaciones por GET ni sesión que cerrar con DELETE.
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32000, message: "Método no permitido: usá POST." }, id: null },
      { status: 405, headers: { Allow: "POST" } },
    );
  }
  // Cloudflare informa el país de quien hace la consulta; datos.gob.ar responde distinto fuera de Argentina.
  const paisCliente = (request as Request & { cf?: { country?: string } }).cf?.country;
  const server = createServer({ ...LIMITES_REMOTO, paisCliente });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    // La respuesta JSON ya está completa: se puede liberar el servidor.
    void transport.close();
    void server.close();
  }
}
