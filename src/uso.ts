// Conteo anónimo de uso (Workers Analytics Engine, dataset "datosgobar_mcp_uso").
// Se guarda solo: tipo de evento, la app que se conecta (la informa ella misma al conectarse), la herramienta, el sector de
// panorama_sector, si la consulta salió bien o falló y cuánto tardó. Nunca el texto de las preguntas ni de los errores,
// otros argumentos, la IP ni nada que identifique a una persona.
// Cloudflare conserva estos datos tres meses. Se leen con scripts/uso.mjs.
//
// Columnas: blob1 tipo (conexion | herramienta), blob2 app (en herramienta, solo con el protocolo 2026-07-28), blob3 herramienta, blob4 sector, blob5 resultado;
// double1 siempre 1, double2 milisegundos que tardó el servidor en responder.

export interface DatasetUso {
  writeDataPoint(punto: { blobs?: string[]; doubles?: number[]; indexes?: string[] }): void;
}

/** Las pruebas automáticas mandan este encabezado para no contarse como uso. */
export const ENCABEZADO_PRUEBA = "x-datosgobar-prueba";

/**
 * Cómo terminó una consulta a una herramienta:
 * - ok: respondió con datos.
 * - error: la herramienta explicó un problema (dataset inexistente, servidor de origen caído, formato no soportado…).
 *   Incluye pedidos mal armados, así que no todo error es una falla del conector.
 * - error_protocolo: el pedido no llegó a la herramienta (argumentos inválidos, herramienta inexistente).
 * - fallo_servidor: el conector respondió 5xx o algo que no se pudo leer.
 * Si Cloudflare corta el Worker por exceso de recursos (error 1102), no llega a contarse: eso se ve en el panel de Cloudflare.
 */
export type Resultado = "ok" | "error" | "error_protocolo" | "fallo_servidor";

const corto = (v: unknown, max = 40) => (typeof v === "string" ? v.trim().toLowerCase().slice(0, max) : "");

type Mensaje = { id?: unknown; method?: string; params?: Record<string, any>; result?: { isError?: boolean }; error?: unknown };

const mensajes = (cuerpo: unknown): Mensaje[] =>
  (Array.isArray(cuerpo) ? cuerpo : [cuerpo]).filter((m): m is Mensaje => !!m && typeof m === "object");

/** Los mensajes de una respuesta: JSON (uno o varios) o eventos SSE ("data: {...}"), según lo que elija el SDK. */
async function mensajesDeRespuesta(respuesta: Response): Promise<Mensaje[]> {
  const texto = await respuesta.text();
  if (!/event-stream/i.test(respuesta.headers.get("content-type") ?? "")) return mensajes(JSON.parse(texto));
  const out: Mensaje[] = [];
  for (const evento of texto.split(/\r?\n\r?\n/)) {
    const datos = evento
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).replace(/^ /, ""))
      .join("\n");
    if (datos) out.push(...mensajes(JSON.parse(datos)));
  }
  return out;
}

/** Lee la respuesta y devuelve el resultado de cada id. */
async function resultadosPorId(respuesta: Response | undefined): Promise<Map<unknown, Resultado> | null> {
  if (!respuesta || respuesta.status >= 500) return null;
  try {
    const porId = new Map<unknown, Resultado>();
    for (const m of await mensajesDeRespuesta(respuesta)) {
      porId.set(m.id, m.error ? "error_protocolo" : m.result?.isError ? "error" : "ok");
    }
    return porId;
  } catch {
    return null;
  }
}

export async function registrarUso(dataset: DatasetUso | undefined, request: Request, respuesta?: Response, ms = 0): Promise<void> {
  if (!dataset || request.method !== "POST" || request.headers.has(ENCABEZADO_PRUEBA)) return;
  let pedidos: Mensaje[];
  try {
    pedidos = mensajes(await request.json());
  } catch {
    return;
  }
  const llamadas = pedidos.filter((m) => m.method === "tools/call");
  const resultados = llamadas.length ? await resultadosPorId(respuesta) : null;
  for (const m of pedidos) {
    if (m.method === "initialize") {
      dataset.writeDataPoint({ blobs: ["conexion", corto(m.params?.clientInfo?.name) || "desconocida", "", "", ""], doubles: [1, 0], indexes: ["conexion"] });
    } else if (m.method === "tools/call") {
      const herramienta = corto(m.params?.name);
      const sector = herramienta === "panorama_sector" ? corto(m.params?.arguments?.sector) : "";
      const resultado: Resultado = resultados?.get(m.id) ?? "fallo_servidor";
      // Desde el protocolo 2026-07-28 no hay "initialize": la app se presenta en cada pedido, dentro de _meta.
      const app = corto(m.params?._meta?.["io.modelcontextprotocol/clientInfo"]?.name);
      dataset.writeDataPoint({ blobs: ["herramienta", app, herramienta, sector, resultado], doubles: [1, Math.max(0, Math.round(ms))], indexes: ["herramienta"] });
    }
  }
}
