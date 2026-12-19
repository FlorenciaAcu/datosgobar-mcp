/**
 * Copias de respaldo de archivos que la versión en la nube no puede descargar.
 *
 * Los servidores de la Secretaría de Energía y de Economía (datos.energia.gob.ar, www.energia.gob.ar, www.mecon.gob.ar)
 * no aceptan conexiones desde fuera de Argentina (verificado el 19/12/2026 desde Cloudflare y desde Vercel en São Paulo).
 * scripts/espejo.mjs corre una vez por día desde una conexión en Argentina, baja esos archivos tal cual, los comprime con gzip
 * y los guarda en Workers KV (binding ESPEJO) con la URL original como clave. Acá se leen y se descomprimen al vuelo.
 *
 * La copia es el mismo archivo, byte a byte: no se edita ni se procesa. La respuesta avisa que es una copia y de qué fecha.
 */

/** Lo mínimo de KVNamespace que se usa, para no depender de los tipos de Cloudflare en la versión local. */
interface KvLectura {
  getWithMetadata<M>(key: string, opts: { type: "stream" }): Promise<{ value: ReadableStream | null; metadata: M | null }>;
}

export interface MetaEspejo {
  /** Fecha y hora (ISO) en que se descargó del servidor original. */
  descargado: string;
  /** Content-Type que respondió el servidor original. */
  ct?: string;
  /** Tamaño del archivo original, sin comprimir. */
  bytes?: number;
}

/** Hosts con copia: si la descarga directa falla desde la nube, se busca la copia. */
export const HOSTS_CON_COPIA = /(^|\.)energia\.gob\.ar$|^www\.mecon\.gob\.ar$/i;

let kv: KvLectura | undefined;

/** El Worker lo llama en cada pedido con su binding; en la versión local queda sin definir y no hay copias. */
export function usarEspejo(binding: KvLectura | undefined): void {
  kv = binding;
}

export const hayEspejo = () => kv !== undefined;

/** Clave con la fecha de la última corrida completa del script: todas las copias se compararon con el original ese día. */
export const CLAVE_ESTADO = "__ultima_corrida";

/** Devuelve la copia de una URL como Response (ya descomprimida) o null si no hay copia. Encabezados x-copia-descargada (cuándo se bajó este contenido) y x-copia-verificada (última vez que se comparó con el original). */
export async function leerCopia(url: string): Promise<Response | null> {
  if (!kv) return null;
  const [{ value, metadata }, corrida] = await Promise.all([
    kv.getWithMetadata<MetaEspejo>(url, { type: "stream" }),
    kv.getWithMetadata<MetaEspejo>(CLAVE_ESTADO, { type: "stream" }),
  ]);
  await corrida.value?.cancel();
  if (!value || !metadata) return null;
  const cuerpo = value.pipeThrough(new DecompressionStream("gzip"));
  return new Response(cuerpo, {
    headers: {
      "content-type": metadata.ct ?? "application/octet-stream",
      "x-copia-descargada": metadata.descargado,
      ...(corrida.metadata ? { "x-copia-verificada": corrida.metadata.descargado } : {}),
    },
  });
}
