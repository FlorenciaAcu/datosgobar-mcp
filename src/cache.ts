// Caché de respuestas de las APIs del Estado, para responder rápido y no repetir consultas lentas.
// En Cloudflare usa la Cache API (compartida por los pedidos que atiende la misma ubicación) y, además,
// la memoria del proceso. En local usa solo la memoria. Los errores no se guardan.

const memoria = new Map<string, { vence: number; valor: string }>();
const MAX_EN_MEMORIA = 300;

function guardarEnMemoria(clave: string, valor: string, ttlS: number) {
  if (memoria.size >= MAX_EN_MEMORIA) {
    // Borra la entrada más vieja (Map conserva el orden de inserción).
    const primera = memoria.keys().next().value;
    if (primera !== undefined) memoria.delete(primera);
  }
  memoria.set(clave, { vence: Date.now() + ttlS * 1000, valor });
}

function cacheCompartida(): Cache | undefined {
  return (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
}

/** Devuelve el texto guardado para `clave` o lo produce y lo guarda durante `ttlS` segundos. */
export async function conCache(clave: string, ttlS: number, producir: () => Promise<string>): Promise<string> {
  const enMemoria = memoria.get(clave);
  if (enMemoria && enMemoria.vence > Date.now()) return enMemoria.valor;

  const compartida = cacheCompartida();
  const pedido = new Request(`https://cache.datosgobar-mcp.invalid/${encodeURIComponent(clave)}`);
  if (compartida) {
    const guardada = await compartida.match(pedido).catch(() => undefined);
    if (guardada) {
      const valor = await guardada.text();
      guardarEnMemoria(clave, valor, ttlS);
      return valor;
    }
  }

  const valor = await producir();
  guardarEnMemoria(clave, valor, ttlS);
  if (compartida) {
    await compartida
      .put(pedido, new Response(valor, { headers: { "Cache-Control": `max-age=${ttlS}`, "Content-Type": "application/json" } }))
      .catch(() => {});
  }
  return valor;
}
