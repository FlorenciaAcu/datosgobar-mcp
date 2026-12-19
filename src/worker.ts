// Entrada para Cloudflare Workers. Solo atiende el endpoint del conector (/mcp).
// Todo lo demás redirige a la página del conector en el portfolio.
import { handleMcpRequest } from "./handler.js";

const LANDING = "https://www.florenciaux.com/mcp-datosgobar";

// Bindings de Workers Rate Limiting (ver [[ratelimits]] en wrangler.toml).
interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

interface Env {
  MCP_RATE_LIMITER?: RateLimiter;
  MCP_RATE_LIMITER_ANTHROPIC?: RateLimiter;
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname !== "/mcp") return Response.redirect(LANDING, 301);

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
    return handleMcpRequest(request);
  },
};
