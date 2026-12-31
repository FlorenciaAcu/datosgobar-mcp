// Examen del conector: le hace a Claude preguntas reales, con el conector como única herramienta, y corrige las respuestas
// contra los archivos y las APIs originales. Corrige un programa, no otra IA.
//
//   node examen/correr.mjs                      toma el examen a la versión de esta carpeta (antes: npm run build)
//   node examen/correr.mjs --conector URL       a un conector publicado
//   node examen/correr.mjs --solo id1,id2       solo esas preguntas
//   node examen/correr.mjs --esperado           muestra las respuestas correctas, sin preguntar nada
//   node examen/correr.mjs --corregir r.json    corrige respuestas ya guardadas: [{ id, respuesta, herramientas }]
//
// Usa Claude Code con la sesión de quien lo corre: gasta de su plan. MODELO elige el modelo (por defecto, sonnet).
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cerrar } from "./fuentes.mjs";
import { PREGUNTAS } from "./preguntas.mjs";

const args = process.argv.slice(2);
const opcion = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const solo = opcion("--solo")?.split(",");
const preguntas = PREGUNTAS.filter((p) => !solo || solo.includes(p.id));
const raiz = fileURLToPath(new URL("..", import.meta.url));

/** Números de un texto en formato argentino (1.234.567,8) o inglés, con "mil" y "millones". */
export function numeros(texto) {
  const out = [];
  for (const m of texto.replace(/[*_\u00a0\u202f]/g, (c) => (c === "*" || c === "_" ? "" : " ")).matchAll(/\d[\d.,]*(?:\s*(?:mil millones|millones|millón|mil|M)\b)?/g)) {
    const [, n, escala] = /^([\d.,]*\d)[.,]?\s*(\D*)$/.exec(m[0]) ?? [];
    if (!n) continue;
    const factor = /mil millones/.test(escala) ? 1e9 : /millon|millón|^M$/.test(escala) ? 1e6 : /mil/.test(escala) ? 1e3 : 1;
    const lecturas = new Set();
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(n)) lecturas.add(Number(n.replace(/\./g, "").replace(",", ".")));
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(n)) lecturas.add(Number(n.replace(/,/g, "")));
    if (/^\d+(,\d+)?$/.test(n)) lecturas.add(Number(n.replace(",", ".")));
    if (/^\d+\.\d+$/.test(n) && !/^\d{1,3}\.\d{3}$/.test(n)) lecturas.add(Number(n));
    for (const v of lecturas) out.push(v, ...(factor > 1 ? [v * factor] : []));
  }
  return out;
}

/** Compara sin signo: que subió o bajó se dice con palabras. */
const coincide = (hallados, esperado, { tol = 0.01, abs }) => {
  const e = Math.abs(esperado);
  // Una cantidad chica (38 panaderías) tiene que ser exacta.
  const margen = abs ?? (Number.isInteger(esperado) && e < 1000 ? 0 : e * tol);
  return hallados.some((n) => Math.abs(n - e) <= margen + 1e-9);
};

export async function corregir(p, { respuesta, herramientas }) {
  const fallas = [];
  const hallados = numeros(respuesta);
  if (!respuesta.trim()) fallas.push("no respondió");
  if (p.sin_herramientas && herramientas.length) fallas.push(`consultó ${herramientas.join(", ")} en lugar de preguntar primero`);
  if (p.herramientas && !p.herramientas.some((h) => herramientas.includes(h))) fallas.push(`no usó ${p.herramientas.join(" ni ")}`);
  for (const c of p.cifras ? await p.cifras() : []) {
    const opciones = c.alguna ?? [c.valor];
    if (opciones.some((v) => !Number.isFinite(v))) throw new Error(`${p.id}: no se pudo calcular la respuesta esperada (${c.que})`);
    if (!opciones.some((v) => coincide(hallados, v, c))) fallas.push(`falta o no coincide: ${c.que} (${opciones.map((v) => Math.round(v * 100) / 100).join(" o ")})`);
  }
  for (const re of p.dice ?? []) if (!re.test(respuesta)) fallas.push(`no dice ${re}`);
  for (const re of p.no_dice ?? []) if (re.test(respuesta)) fallas.push(`dice ${re}`);
  if (p.herramientas && p.cifras && !/https?:\/\/|CEP XXI|INDEC|Secretar[ií]a|RIPTE|BNA|Banco/.test(respuesta)) fallas.push("no cita la fuente");
  return fallas;
}

function preguntar(texto, config, carpeta) {
  return new Promise((listo, error) => {
    const p = spawn(
      "claude",
      ["-p", "--mcp-config", config, "--strict-mcp-config", "--setting-sources", "", "--allowedTools", "mcp__datosgobar", "--tools", "", "--model", process.env.MODELO ?? "sonnet", "--output-format", "stream-json", "--verbose"],
      { cwd: carpeta, stdio: ["pipe", "pipe", "inherit"], shell: process.platform === "win32" },
    );
    let salida = "";
    p.stdout.on("data", (d) => (salida += d));
    p.on("error", error);
    p.on("close", () => {
      const eventos = salida.split("\n").filter(Boolean).map((l) => JSON.parse(l));
      const fin = eventos.find((e) => e.type === "result");
      if (!fin || fin.is_error) return error(new Error(fin?.result ?? "Claude Code no devolvió una respuesta"));
      const herramientas = eventos
        .filter((e) => e.type === "assistant")
        .flatMap((e) => e.message.content)
        .filter((c) => c.type === "tool_use")
        .map((c) => c.name.replace(/^mcp__datosgobar__/, ""));
      listo({ respuesta: fin.result ?? "", herramientas });
    });
    p.stdin.end(texto);
  });
}

if (args.includes("--esperado")) {
  for (const p of preguntas) {
    console.log(`\n${p.id} — ${p.pregunta}`);
    for (const c of p.cifras ? await p.cifras() : []) console.log(`   ${c.que}: ${(c.alguna ?? [c.valor]).map((v) => Math.round(v * 100) / 100).join(" | ")}`);
    if (p.nota) console.log(`   ${p.nota}`);
  }
} else {
  const guardadas = opcion("--corregir") && new Map(JSON.parse(readFileSync(opcion("--corregir"), "utf8")).map((r) => [r.id, r]));
  const carpeta = mkdtempSync(join(tmpdir(), "examen-")); // vacía: que no lea nada del repositorio
  const config = join(carpeta, "mcp.json");
  const url = opcion("--conector");
  writeFileSync(config, JSON.stringify({ mcpServers: { datosgobar: url ? { type: "http", url, headers: { "x-datosgobar-prueba": "1" } } : { command: "node", args: [join(raiz, "dist/index.js")] } } }));
  const resultados = [];
  for (const p of preguntas) {
    const r = guardadas ? guardadas.get(p.id) : await preguntar(p.pregunta, config, carpeta).catch((e) => ({ error: e.message }));
    const fallas = !r ? ["sin respuesta guardada"] : r.error ? [`no se pudo preguntar: ${r.error}`] : await corregir(p, r);
    resultados.push({ id: p.id, perfil: p.perfil, pregunta: p.pregunta, aprobada: !fallas.length, fallas, ...r });
    console.log(`${fallas.length ? "✗" : "✓"} ${p.pregunta}${fallas.map((f) => `\n    ${f}`).join("")}`);
  }
  const bien = resultados.filter((r) => r.aprobada).length;
  mkdirSync(join(raiz, "examen/resultados"), { recursive: true });
  const archivo = join(raiz, `examen/resultados/${new Date().toISOString().slice(0, 16).replace(":", "")}.json`);
  writeFileSync(archivo, JSON.stringify(resultados, null, 2));
  console.log(`\n${bien} de ${resultados.length} bien. Respuestas completas: ${archivo}`);
  process.exitCode = bien === resultados.length ? 0 : 1;
}
await cerrar();
