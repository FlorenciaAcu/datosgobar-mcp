// Conteo anónimo de uso (Workers Analytics Engine, dataset "datosgobar_mcp_uso").
// Se guarda solo: tipo de evento, la app que se conecta (la informa ella misma al conectarse), la herramienta y el sector de
// panorama_sector. Nunca el texto de las preguntas, otros argumentos, la IP ni nada que identifique a una persona.
// Cloudflare conserva estos datos tres meses. Se leen con scripts/uso.mjs.

export interface DatasetUso {
  writeDataPoint(punto: { blobs?: string[]; doubles?: number[]; indexes?: string[] }): void;
}

/** Las pruebas automáticas mandan este encabezado para no contarse como uso. */
export const ENCABEZADO_PRUEBA = "x-datosgobar-prueba";

const corto = (v: unknown, max = 40) => (typeof v === "string" ? v.trim().toLowerCase().slice(0, max) : "");

export async function registrarUso(dataset: DatasetUso | undefined, request: Request): Promise<void> {
  if (!dataset || request.method !== "POST" || request.headers.has(ENCABEZADO_PRUEBA)) return;
  let cuerpo: unknown;
  try {
    cuerpo = await request.json();
  } catch {
    return;
  }
  for (const m of Array.isArray(cuerpo) ? cuerpo : [cuerpo]) {
    if (!m || typeof m !== "object") continue;
    const { method, params } = m as { method?: string; params?: Record<string, any> };
    if (method === "initialize") {
      dataset.writeDataPoint({ blobs: ["conexion", corto(params?.clientInfo?.name) || "desconocida", "", ""], doubles: [1], indexes: ["conexion"] });
    } else if (method === "tools/call") {
      const herramienta = corto(params?.name);
      const sector = herramienta === "panorama_sector" ? corto(params?.arguments?.sector) : "";
      dataset.writeDataPoint({ blobs: ["herramienta", "", herramienta, sector], doubles: [1], indexes: ["herramienta"] });
    }
  }
}
