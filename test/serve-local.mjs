// Servidor HTTP mínimo para probar el handler en local, igual que lo recibe el Worker.
import { createServer } from "node:http";
import { handleMcpRequest } from "../dist/handler.js";

const port = Number(process.env.PORT ?? 8787);
createServer(async (req, res) => {
  if (req.url !== "/mcp") { res.writeHead(404).end(); return; }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const request = new Request(`http://localhost:${port}${req.url}`, {
    method: req.method,
    headers: req.headers,
    body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks),
  });
  const response = await handleMcpRequest(request);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(port, () => console.log(`MCP en http://localhost:${port}/mcp`));
