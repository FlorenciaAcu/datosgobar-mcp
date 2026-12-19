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
const desde = `timestamp > NOW() - INTERVAL '${dias}' DAY AND blob2 != 'diagnostico-conteo'`;
// _sample_interval compensa el muestreo que Cloudflare aplica con mucho volumen.
const [porDia, apps, herramientas, sectores] = await Promise.all([
  sql(`SELECT toDate(timestamp) AS dia, SUM(IF(blob1 = 'conexion', _sample_interval, 0)) AS conexiones, SUM(IF(blob1 = 'herramienta', _sample_interval, 0)) AS consultas FROM datosgobar_mcp_uso WHERE ${desde} GROUP BY dia ORDER BY dia`),
  sql(`SELECT blob2 AS app, SUM(_sample_interval) AS n FROM datosgobar_mcp_uso WHERE ${desde} AND blob1 = 'conexion' GROUP BY app ORDER BY n DESC`),
  sql(`SELECT blob3 AS herramienta, SUM(_sample_interval) AS n FROM datosgobar_mcp_uso WHERE ${desde} AND blob1 = 'herramienta' GROUP BY herramienta ORDER BY n DESC`),
  sql(`SELECT blob4 AS sector, SUM(_sample_interval) AS n FROM datosgobar_mcp_uso WHERE ${desde} AND blob1 = 'herramienta' AND blob3 = 'panorama_sector' GROUP BY sector ORDER BY n DESC`),
]);

const total = (filas, col) => filas.reduce((s, f) => s + Number(f[col]), 0);
console.log(`Uso del conector, últimos ${dias} días (sin las pruebas automáticas)\n`);
console.log(`Conexiones: ${total(porDia, "conexiones")}   Consultas a herramientas: ${total(porDia, "consultas")}\n`);
console.log("Por día");
for (const f of porDia) console.log(`  ${f.dia}  ${String(f.conexiones).padStart(5)} conexiones  ${String(f.consultas).padStart(6)} consultas`);
for (const [titulo, filas, col] of [["Apps", apps, "app"], ["Herramientas", herramientas, "herramienta"], ["Industrias pedidas en panorama_sector", sectores, "sector"]]) {
  console.log(`\n${titulo}`);
  if (!filas.length) console.log("  (sin datos todavía)");
  for (const f of filas) console.log(`  ${String(f.n).padStart(6)}  ${f[col] || "(sin dato)"}`);
}
console.log("\nLa cifra más fiel es la de consultas a herramientas. Las conexiones cuentan menos que los chats: claude.ai reutiliza una conexión ya abierta (verificado el 19/12/2026).");
console.log("Cloudflare tarda unos minutos en sumar cada uso. Nada de esto son personas distintas: el conteo no identifica a nadie.");
