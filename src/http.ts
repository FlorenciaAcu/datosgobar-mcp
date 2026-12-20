import { conCache } from "./cache.js";

const USER_AGENT = "datosgobar-mcp/0.2 (+https://github.com/FlorenciaAcu/datosgobar-mcp)";

export class ApiError extends Error {}

export interface OpcionesCache {
  /** Segundos que se guarda la respuesta. */
  segundos: number;
  /** Separa respuestas que dependen de quién consulta (el catálogo cambia fuera de Argentina). */
  grupo?: string;
}

/** Como fetchJsonSinCache, pero guarda la respuesta si se pide `cache`. */
export async function fetchJson<T = any>(url: string, timeoutMs = 30_000, retries = 1, cache?: OpcionesCache): Promise<T> {
  if (!cache) return fetchJsonSinCache<T>(url, timeoutMs, retries);
  const texto = await conCache(`${cache.grupo ?? ""}|${url}`, cache.segundos, async () =>
    JSON.stringify(await fetchJsonSinCache(url, timeoutMs, retries)),
  );
  return JSON.parse(texto) as T;
}

/** GET con timeout y un reintento ante 5xx o timeout (las APIs públicas devuelven 504 con frecuencia). */
async function fetchJsonSinCache<T = any>(url: string, timeoutMs = 30_000, retries = 1): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status >= 500)
        throw new ApiError(
          `El servicio respondió ${res.status} (${new URL(url).host}): es una falla del lado del portal, no de la consulta. ` +
            `Probá de nuevo en un momento; para indicadores en el tiempo, buscar_series no depende del catálogo.`,
        );
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        const detail = body?.error?.message ?? body?.errores?.[0]?.mensaje ?? body?.errors?.[0]?.error ?? "";
        throw new ApiError(`Error ${res.status} en ${new URL(url).host}${detail ? `: ${detail}` : ""}`);
      }
      if (body === null) throw new ApiError(`La respuesta de ${new URL(url).host} no es JSON válido.`);
      return body as T;
    } catch (err) {
      lastError = err;
      const retriable =
        (err instanceof ApiError && /respondió 5\d\d/.test(err.message)) ||
        (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError" || err.message === "fetch failed"));
      if (!retriable || attempt === retries) break;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  if (lastError instanceof Error && lastError.name === "TimeoutError") {
    throw new ApiError(`Tiempo de espera agotado consultando ${new URL(url).host}. Probá de nuevo en unos minutos.`);
  }
  throw lastError instanceof Error ? lastError : new ApiError(String(lastError));
}

export function buildUrl(base: string, params: Record<string, string | number | boolean | undefined | null>): string {
  const url = new URL(base);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  return url.toString();
}

/** Solo se descargan archivos de dominios del Estado argentino, para no convertir el servidor en un proxy abierto.
 *  gob.ar y gov.ar están reservados a organismos de gobierno (NIC Argentina); varias provincias usan gov.ar
 *  (Neuquén, Mendoza, Río Negro, Entre Ríos). */
export const esDominioDelEstado = (host: string) => /(^|\.)go[bv]\.ar$/.test(host.toLowerCase());

export function assertAllowedHost(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ApiError(`URL inválida: ${rawUrl}`);
  }
  if (!["http:", "https:"].includes(url.protocol)) throw new ApiError("Solo se admiten URLs http(s).");
  const host = url.hostname.toLowerCase();
  if (!esDominioDelEstado(host)) {
    throw new ApiError(`Por seguridad solo se leen archivos de dominios del Estado argentino, *.gob.ar o *.gov.ar (recibido: ${host}).`);
  }
  return url;
}

export { USER_AGENT };
