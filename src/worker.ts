// Entrada para Cloudflare Workers. Solo atiende el endpoint del conector (/mcp).
// Todo lo demás redirige a la página del conector en el portfolio.
import { handleMcpRequest } from "./handler.js";
import { copiaComprimida, leerCopia, MAX_EDAD_PANORAMA_MS, panoramaPublicado, usarEspejo } from "./espejo.js";
import { claveProvincia, COPIAS_PUBLICAS, SECTOR_IDS, type SectorId } from "./sectores.js";
import { registrarUso, type DatasetUso } from "./uso.js";
// Archivos del ícono (assets/): wrangler los incluye como módulos según [[rules]] en wrangler.toml.
import ICONO_SVG from "../assets/icon.svg";
import ICONO_ICO from "../assets/favicon.ico";
import ICONO_32 from "../assets/icon-32.png";
import ICONO_180 from "../assets/icon-180.png";
import ICONO_512 from "../assets/icon-512.png";

const LANDING = "https://www.florenciaux.com/mcp-datosgobar";

// Bindings de Workers Rate Limiting (ver [[ratelimits]] en wrangler.toml).
interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

interface Env {
  MCP_RATE_LIMITER?: RateLimiter;
  MCP_RATE_LIMITER_ANTHROPIC?: RateLimiter;
  /** Copias diarias de los archivos de Energía y Minería (src/espejo.ts, scripts/espejo.mjs). */
  ESPEJO?: Parameters<typeof usarEspejo>[0];
  /** Conteo anónimo de uso (src/uso.ts). */
  USO?: DatasetUso;
  /** Token del Catálogo API-INDEC (secreto de Cloudflare: `wrangler secret put INDEC_API_TOKEN`). Lo usa src/indec.ts. */
  INDEC_API_TOKEN?: string;
}

// Debe coincidir con `period` en wrangler.toml.
const PERIODO_SEGUNDOS = 60;

// Direcciones de salida de Anthropic (conectores de claude.ai), según
// https://platform.claude.com/docs/en/api/ip-addresses (revisado el 19/12/2026).
// Todas las personas que usan el conector desde claude.ai llegan desde acá, así que comparten un límite más alto.
const RANGOS_ANTHROPIC: Array<[number, number]> = [
  rangoIPv4("160.79.104.0", 21),
  rangoIPv4("153.61.208.0", 20),
];

function ipv4ANumero(ip: string): number | null {
  const partes = ip.split(".");
  if (partes.length !== 4) return null;
  let n = 0;
  for (const p of partes) {
    const v = Number(p);
    if (!/^\d{1,3}$/.test(p) || v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

function rangoIPv4(base: string, prefijo: number): [number, number] {
  const inicio = ipv4ANumero(base)!;
  return [inicio, inicio + 2 ** (32 - prefijo) - 1];
}

function esDeAnthropic(ip: string): boolean {
  const n = ipv4ANumero(ip);
  return n !== null && RANGOS_ANTHROPIC.some(([desde, hasta]) => n >= desde && n <= hasta);
}

// Con IPv6 cada conexión recibe un bloque /64 entero y puede rotar direcciones dentro de él:
// se cuenta por bloque para que no alcance con cambiar de dirección para saltar el límite.
export function claveDeLimite(ip: string): string {
  if (!ip.includes(":")) return ip;
  const [izq, der = ""] = ip.toLowerCase().split("::");
  const a = izq ? izq.split(":") : [];
  const b = der ? der.split(":") : [];
  const relleno = ip.includes("::") ? Array(Math.max(0, 8 - a.length - b.length)).fill("0") : [];
  const grupos = [...a, ...relleno, ...b].slice(0, 4).map((g) => g.replace(/^0+(?=.)/, ""));
  return `${grupos.join(":")}::/64`;
}

function demasiadosPedidos(): Response {
  return Response.json(
    {
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: `Demasiados pedidos desde esta conexión. Esperá ${PERIODO_SEGUNDOS} segundos y volvé a intentar.`,
      },
      id: null,
    },
    { status: 429, headers: { "Retry-After": String(PERIODO_SEGUNDOS) } },
  );
}

const CACHE_ICONO = "public, max-age=86400";

/** Ícono propio del conector, para que las apps (Claude, ChatGPT, navegadores) no muestren el favicon del portfolio. */
function icono(pathname: string): Response | undefined {
  const png = (datos: ArrayBuffer) => new Response(datos, { headers: { "Content-Type": "image/png", "Cache-Control": CACHE_ICONO } });
  switch (pathname) {
    case "/favicon.svg":
    case "/icon.svg":
      return new Response(ICONO_SVG, { headers: { "Content-Type": "image/svg+xml", "Cache-Control": CACHE_ICONO } });
    case "/favicon.ico":
      return new Response(ICONO_ICO, { headers: { "Content-Type": "image/x-icon", "Cache-Control": CACHE_ICONO } });
    case "/favicon-32.png":
      return png(ICONO_32);
    case "/apple-touch-icon.png":
    case "/apple-touch-icon-precomposed.png":
      return png(ICONO_180);
    case "/icon.png":
      return png(ICONO_512);
  }
}

/** La raíz es una página propia, sin redirección ni canónica hacia el portfolio: así Google (y los clientes que toman el ícono
 *  de Google, como claude.ai) le asignan este ícono y no el de florenciaux.com. La explicación completa está en LANDING. */
const RAIZ = `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MCP datos.gob.ar: datos abiertos de Argentina para asistentes de IA</title>
<meta name="description" content="Conector MCP para consultar los datos abiertos del Estado argentino (datos.gob.ar) desde Claude, ChatGPT y otros asistentes, con la fuente de cada número.">
<link rel="canonical" href="https://datos.florenciaux.com/">
<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="icon" href="/favicon.ico" sizes="32x32"><link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Manrope:wght@300;400;500&family=Space+Grotesk:wght@500&display=swap">
<style>
/* Floe Ecosystem, tema oscuro (DESIGN.md de florenciaux): Space Grotesk 500 para títulos y código, Manrope liviana para el resto. */
:root{--surface:#0a0a0a;--raised:#1a1a1a;--line:#262626;--ink:#fff;--ink-2:#d1d5db;--muted:#9ca3af;--accent:#ff006e;--cyan:#00e5ff}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--surface);color:var(--ink-2);font:300 16px/1.65 Manrope,system-ui,sans-serif;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:36rem;padding:2.5rem 1.5rem}
img{display:block;width:56px;height:56px}
h1{font-family:'Space Grotesk',system-ui,sans-serif;font-weight:500;color:var(--ink);font-size:26px;line-height:1.1;letter-spacing:-.035em;margin:1.5rem 0 .75rem}
@media(min-width:768px){h1{font-size:34px}}
p{margin:0 0 1rem}
.url{display:block;margin-top:.5rem;padding:.75rem 1rem;background:var(--raised);border:1px solid var(--line);border-radius:8px;font-family:'Space Grotesk',system-ui,sans-serif;font-weight:500;color:var(--cyan);letter-spacing:-.01em;overflow-wrap:anywhere}
.links{font-weight:400;margin-top:1.5rem}
a{color:var(--accent);text-underline-offset:4px}
a:hover{color:var(--ink)}
a:focus-visible{outline:2px solid var(--accent);outline-offset:3px;border-radius:2px}
.nota{font-size:14px;font-weight:400;line-height:1.55;color:var(--muted);margin-top:2rem;padding-top:1rem;border-top:1px solid var(--line)}
</style></head>
<body><main><img src="/icon.svg" alt="" width="56" height="56">
<h1>MCP datos.gob.ar</h1>
<p>Conector para consultar los datos abiertos del Estado argentino desde tu asistente de IA, con la fuente de cada número.</p>
<p>Dirección del conector: <code class="url">https://datos.florenciaux.com/mcp</code></p>
<p class="links"><a href="${LANDING}">Cómo conectarlo y qué puede hacer</a> · <a href="https://github.com/FlorenciaAcu/datosgobar-mcp">Código en GitHub</a></p>
<p class="nota">Proyecto independiente, no oficial. Usa los datos de <a href="https://datos.gob.ar/">datos.gob.ar</a>.</p>
</main></body></html>`;

const ROBOTS = "User-agent: *\nAllow: /\nDisallow: /mcp\nDisallow: /api/\n";

/** Respuesta JSON pública: cualquier sitio puede leerla (son datos abiertos) y se guarda una hora en caché. */
function json(datos: unknown, status = 200): Response {
  return Response.json(datos, {
    status,
    headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": status === 200 ? "public, max-age=3600" : "no-store" },
  });
}

/** GET /api/panorama?sector=petroleo_gas&provincia=Neuquén: el panorama ya calculado de una industria, con la serie de
 *  evolución de cada indicador. Es la fuente del tablero de industrias. Solo entrega lo calculado por scripts/panoramas.mjs:
 *  nunca calcula en vivo. Si el cálculo tiene más de 3 días lo entrega igual, marcado como desactualizado. */
async function apiPanorama(url: URL): Promise<Response> {
  const sector = url.searchParams.get("sector") ?? "";
  if (!SECTOR_IDS.includes(sector as SectorId)) return json({ error: `sector debe ser uno de: ${SECTOR_IDS.join(", ")}` }, 400);
  const provincia = url.searchParams.get("provincia")?.trim() ?? "";
  const guardado = await panoramaPublicado(sector, provincia ? claveProvincia(provincia) : "");
  if (!guardado) {
    return json({ error: provincia ? `No hay un panorama calculado de ${sector} para '${provincia}'.` : `Todavía no hay un panorama calculado de ${sector}.` }, 404);
  }
  const edad = Date.now() - Date.parse(guardado.calculado);
  return json({ ...guardado.panorama, calculado: guardado.calculado, desactualizado: !(edad <= MAX_EDAD_PANORAMA_MS) });
}

/** GET /api/copia?dataset=precios-en-surtidor: la copia diaria de un archivo de Energía, tal como lo publica el original.
 *  La usa el tablero de industrias para los listados de empresas, que no están en los panoramas. Solo los datasets de
 *  COPIAS_PUBLICAS. Sale comprimida como está guardada; se descomprime acá solo si quien la pide no acepta gzip. */
async function apiCopia(request: Request): Promise<Response> {
  const dataset = new URL(request.url).searchParams.get("dataset") ?? "";
  if (!Object.hasOwn(COPIAS_PUBLICAS, dataset)) return json({ error: `dataset debe ser uno de: ${Object.keys(COPIAS_PUBLICAS).join(", ")}` }, 400);
  const url = COPIAS_PUBLICAS[dataset];
  const comunes = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "X-Copia-Descargada, X-Copia-Verificada",
    "Cache-Control": "public, max-age=3600",
    Vary: "Accept-Encoding",
  };
  // Cloudflare reescribe Accept-Encoding antes de llegar acá: lo que pidió el cliente está en cf.clientAcceptEncoding.
  const { cf } = request as { cf?: { clientAcceptEncoding?: string } };
  if (/\bgzip\b/i.test(cf?.clientAcceptEncoding ?? request.headers.get("Accept-Encoding") ?? "")) {
    const copia = await copiaComprimida(url);
    if (copia) {
      const headers = {
        ...comunes,
        "Content-Type": copia.ct ?? "text/csv; charset=utf-8",
        "Content-Encoding": "gzip",
        "X-Copia-Descargada": copia.descargada,
        ...(copia.verificada && { "X-Copia-Verificada": copia.verificada }),
      };
      // encodeBody es de Workers: avisa que el cuerpo ya viene comprimido.
      return new Response(copia.cuerpo, { headers, encodeBody: "manual" } as ResponseInit);
    }
  } else {
    const copia = await leerCopia(url);
    if (copia) {
      for (const [k, v] of Object.entries(comunes)) copia.headers.set(k, v);
      return copia;
    }
  }
  return json({ error: "Todavía no hay una copia de este archivo." }, 404);
}

export default {
  async fetch(request: Request, env: Env, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
    // src/indec.ts lee el token de process.env, igual que en la versión local; los secretos de Workers llegan en env.
    if (env.INDEC_API_TOKEN && typeof process !== "undefined" && process.env && !process.env.INDEC_API_TOKEN) process.env.INDEC_API_TOKEN = env.INDEC_API_TOKEN;
    const { pathname } = new URL(request.url);
    const archivoIcono = icono(pathname);
    if (archivoIcono) return archivoIcono;
    if (pathname === "/") return new Response(RAIZ, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": CACHE_ICONO } });
    if (pathname === "/robots.txt") return new Response(ROBOTS, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": CACHE_ICONO } });
    const esApi = pathname === "/api/panorama" || pathname === "/api/copia";
    if (pathname !== "/mcp" && !esApi) return Response.redirect(LANDING, 301);
    usarEspejo(env.ESPEJO);

    // Límite por IP (Cloudflare pone CF-Connecting-IP y no se puede falsificar desde afuera).
    // El contador es aproximado y se lleva por ubicación de Cloudflare: frena abusos, no mide con precisión.
    const ip = request.headers.get("CF-Connecting-IP") ?? "sin-ip";
    const [limitador, clave] = esDeAnthropic(ip)
      ? [env.MCP_RATE_LIMITER_ANTHROPIC, "anthropic"]
      : [env.MCP_RATE_LIMITER, claveDeLimite(ip)];
    if (limitador) {
      const { success } = await limitador.limit({ key: clave });
      if (!success) return demasiadosPedidos();
    }
    if (esApi) {
      if (request.method !== "GET") return json({ error: "Solo GET." }, 405);
      return pathname === "/api/copia" ? apiCopia(request) : apiPanorama(new URL(request.url));
    }
    // El conteo lee copias del pedido y de la respuesta y corre aparte: no demora la respuesta y, si falla, no la afecta.
    const pedido = request.clone();
    const inicio = Date.now();
    let respuesta: Response | undefined;
    try {
      respuesta = await handleMcpRequest(request);
      return respuesta;
    } finally {
      // Si el conector lanzó una excepción, respuesta queda vacía y la consulta se cuenta como fallo_servidor.
      const conteo = registrarUso(env.USO, pedido, respuesta?.clone(), Date.now() - inicio).catch(() => {});
      ctx?.waitUntil(conteo);
    }
  },
};
