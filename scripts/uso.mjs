// Resumen del uso anónimo del conector (src/uso.ts), leído de Workers Analytics Engine.
// Uso: npm run uso            (últimos 7 días)
//      npm run uso -- 30      (últimos 30 días; Cloudflare guarda 3 meses)
// Necesita en .env.uso (no se sube a GitHub; no se llama .env para que wrangler no tome este token en lugar de tu sesión):
//   USO_CF_TOKEN=...          token de Cloudflare con el permiso Account > Account Analytics > Read
//   USO_CF_CUENTA=...         el Account ID que muestra `npx wrangler whoami`
try { process.loadEnvFile(".env.uso"); } catch {}
const { USO_CF_TOKEN: token, USO_CF_CUENTA: cuenta } = process.env;
if (!token || !cuenta) {
  console.error("Falta USO_CF_TOKEN o USO_CF_CUENTA en .env.uso (ver el comentario al principio de scripts/uso.mjs).");
  process.exit(1);
}
const dias = Math.min(90, Math.max(1, Number(process.argv[2]) || 7));

async function sql(consulta) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${cuenta}/analytics_engine/sql`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: consulta,
  });
  if (!r.ok) throw new Error(`Cloudflare respondió ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return (await r.json()).data;
}

// Se excluye la conexión de diagnóstico del 19/12/2026 que verificó que el conteo funcionaba.
// También las pruebas manuales que no mandaron el encabezado x-datosgobar-prueba (horas en UTC).
// Para no sumar más: toda prueba manual contra el conector publicado manda ese encabezado, como test/smoke.mjs.
const PRUEBAS_MANUALES = [
  ["2026-12-20 16:14:00", "2026-12-20 16:15:00"], // lectura repetida del Excel de farmacias (error 1102)
];
const sinPruebas = PRUEBAS_MANUALES.map(([a, b]) => ` AND NOT (timestamp >= toDateTime('${a}') AND timestamp < toDateTime('${b}'))`).join("");
const desde = `timestamp > NOW() - INTERVAL '${dias}' DAY AND blob2 != 'diagnostico-conteo'${sinPruebas}`;
// _sample_interval compensa el muestreo que Cloudflare aplica con mucho volumen.
const [porDia, apps, herramientas, sectores, resultados] = await Promise.all([
  sql(`SELECT toDate(timestamp) AS dia, SUM(IF(blob1 = 'conexion', _sample_interval, 0)) AS conexiones, SUM(IF(blob1 = 'herramienta', _sample_interval, 0)) AS consultas FROM datosgobar_mcp_uso WHERE ${desde} GROUP BY dia ORDER BY dia`),
  // Con el protocolo 2025 la app se presenta al conectarse; con el 2026-07-28, en cada consulta (desde la versión 0.4.10).
  sql(`SELECT blob2 AS app, SUM(IF(blob1 = 'conexion', _sample_interval, 0)) AS conexiones, SUM(IF(blob1 = 'herramienta', _sample_interval, 0)) AS consultas FROM datosgobar_mcp_uso WHERE ${desde} AND (blob1 = 'conexion' OR blob2 != '') GROUP BY app ORDER BY consultas DESC, conexiones DESC`),
  sql(`SELECT blob3 AS herramienta, SUM(_sample_interval) AS n FROM datosgobar_mcp_uso WHERE ${desde} AND blob1 = 'herramienta' GROUP BY herramienta ORDER BY n DESC`),
  sql(`SELECT blob4 AS sector, SUM(_sample_interval) AS n FROM datosgobar_mcp_uso WHERE ${desde} AND blob1 = 'herramienta' AND blob3 = 'panorama_sector' GROUP BY sector ORDER BY n DESC`),
  // Resultado y demora se registran desde la versión 0.4.10: las consultas anteriores quedan "(sin dato)".
  sql(`SELECT blob3 AS herramienta, blob5 AS resultado, SUM(_sample_interval) AS n, SUM(double2 * _sample_interval) / SUM(_sample_interval) AS promedio, MAX(double2) AS maximo FROM datosgobar_mcp_uso WHERE ${desde} AND blob1 = 'herramienta' GROUP BY herramienta, resultado ORDER BY herramienta, n DESC`),
]);

const total = (filas, col) => filas.reduce((s, f) => s + Number(f[col]), 0);
console.log(`Uso del conector, últimos ${dias} días (sin las pruebas automáticas)\n`);
console.log(`Conexiones: ${total(porDia, "conexiones")}   Consultas a herramientas: ${total(porDia, "consultas")}\n`);
console.log("Por día");
for (const f of porDia) console.log(`  ${f.dia}  ${String(f.conexiones).padStart(5)} conexiones  ${String(f.consultas).padStart(6)} consultas`);
console.log("\nApps");
if (!apps.length) console.log("  (sin datos todavía)");
for (const f of apps) console.log(`  ${(f.app || "(sin dato)").padEnd(24)} ${String(f.conexiones).padStart(5)} conexiones  ${String(f.consultas).padStart(6)} consultas`);
for (const [titulo, filas, col] of [["Herramientas", herramientas, "herramienta"], ["Industrias pedidas en panorama_sector", sectores, "sector"]]) {
  console.log(`\n${titulo}`);
  if (!filas.length) console.log("  (sin datos todavía)");
  for (const f of filas) console.log(`  ${String(f.n).padStart(6)}  ${f[col] || "(sin dato)"}`);
}
console.log("\nResultado y demora por herramienta (desde la versión 0.4.10)");
if (!resultados.length) console.log("  (sin datos todavía)");
const NOMBRES = { ok: "bien", error: "error explicado", error_protocolo: "pedido inválido", fallo_servidor: "falla del conector" };
for (const f of resultados) {
  const demora = f.resultado ? `  promedio ${(Number(f.promedio) / 1000).toFixed(1)} s, máximo ${(Number(f.maximo) / 1000).toFixed(1)} s` : "";
  console.log(`  ${String(f.n).padStart(6)}  ${(f.herramienta || "(sin dato)").padEnd(22)} ${(NOMBRES[f.resultado] ?? "(sin dato)").padEnd(20)}${demora}`);
}
console.log("\n«Error explicado» incluye pedidos mal armados (un dataset que no existe): no siempre es una falla del conector.");
console.log("Si Cloudflare corta el conector por exceso de procesamiento (error 1102), esa consulta no se cuenta: se ve en el panel de Cloudflare.");
console.log("\nLa cifra más fiel es la de consultas a herramientas. Las conexiones cuentan menos que los chats: claude.ai reutiliza una conexión ya abierta (verificado el 19/12/2026).");
console.log("Cloudflare tarda unos minutos en sumar cada uso. Nada de esto son personas distintas: el conteo no identifica a nadie.");
