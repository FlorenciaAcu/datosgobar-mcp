// Copia diaria de los archivos de Energía y Minería para la versión en la nube del conector.
//
// Por qué: datos.energia.gob.ar, www.energia.gob.ar y www.mecon.gob.ar no aceptan conexiones desde fuera de Argentina
// (verificado el 19/12/2026), así que el Worker no los puede leer. Este script corre desde una conexión en Argentina,
// baja cada archivo tal cual, lo comprime con gzip y lo guarda en Workers KV (binding ESPEJO) con la URL original como clave.
// El Worker lee esa copia (src/espejo.ts) y avisa en la respuesta que es una copia y de qué fecha.
//
// Uso:  npm run espejo              copia lo nuevo o cambiado
//       npm run espejo -- --prueba  muestra qué haría, sin subir nada
//       npm run espejo -- --solo surtidor   solo los datasets cuyo nombre contiene ese texto
//
// Solo sube lo que cambió (por ETag/Last-Modified y, si hace falta, por el contenido), así que en un día normal escribe poco:
// el plan gratuito de KV permite 1.000 escrituras por día, 1 GB en total y 25 MB por archivo comprimido.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const CARPETA = join(RAIZ, ".espejo"); // estado local y registro (no se sube a git)
const ESTADO = join(CARPETA, "estado.json");
const REGISTRO = join(CARPETA, "registro.log");
const WRANGLER = join(RAIZ, "node_modules", "wrangler", "bin", "wrangler.js");

// Debe coincidir con HOSTS_CON_COPIA en src/espejo.ts.
const HOSTS = /(^|\.)energia\.gob\.ar$|^www\.mecon\.gob\.ar$/i;
const FORMATOS = /^(CSV|XLSX|ZIP)$/i;
/** Archivos más grandes no se copian: después de comprimir no entrarían en KV (25 MB por valor). */
const MAX_ORIGINAL = 150 * 1024 * 1024;
const MAX_COMPRIMIDO = 25 * 1024 * 1024 - 64 * 1024;
const PRUEBA = process.argv.includes("--prueba");
const SOLO = process.argv.includes("--solo") ? process.argv[process.argv.indexOf("--solo") + 1] : undefined;

const run = promisify(execFile);
mkdirSync(CARPETA, { recursive: true });
const estado = existsSync(ESTADO) ? JSON.parse(readFileSync(ESTADO, "utf8")) : {};
const guardarEstado = () => writeFileSync(ESTADO, JSON.stringify(estado, null, 1));
const log = (msg) => {
  const linea = `${new Date().toISOString()} ${msg}`;
  console.log(linea);
  appendFileSync(REGISTRO, linea + "\n");
};
const namespaceId = () => {
  const m = readFileSync(join(RAIZ, "wrangler.toml"), "utf8").match(/binding = "ESPEJO"\s*\nid = "([0-9a-f]+)"/);
  if (!m) throw new Error("No encontré el id del namespace ESPEJO en wrangler.toml");
  return m[1];
};

async function conReintentos(fn, intentos = 4) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= intentos) throw err;
      await new Promise((r) => setTimeout(r, 3000 * i));
    }
  }
}

/** Todos los recursos del catálogo alojados en los servidores bloqueados. Páginas chicas: las grandes se cortan seguido. */
async function recursosBloqueados() {
  const out = new Map();
  for (let start = 0; ; start += 25) {
    const pagina = await conReintentos(async () => {
      const r = await fetch(`https://datos.gob.ar/api/3/action/package_search?rows=25&start=${start}`, { signal: AbortSignal.timeout(60_000) });
      if (!r.ok) throw new Error(`catálogo HTTP ${r.status}`);
      return (await r.json()).result;
    });
    for (const p of pagina.results) {
      for (const rec of p.resources ?? []) {
        let host;
        try {
          host = new URL(rec.url).hostname;
        } catch {
          continue;
        }
        if (HOSTS.test(host) && FORMATOS.test(rec.format ?? "")) out.set(rec.url, { url: rec.url, dataset: p.name, nombre: rec.name });
      }
    }
    if (start + 25 >= pagina.count) break;
  }
  return [...out.values()];
}

async function cabecera(url) {
  const r = await fetch(url, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(60_000) });
  return {
    ok: r.ok,
    status: r.status,
    bytes: Number(r.headers.get("content-length")) || undefined,
    etag: r.headers.get("etag") ?? undefined,
    modificado: r.headers.get("last-modified") ?? undefined,
  };
}

async function bajar(url) {
  const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(15 * 60_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  return { buf, ct: r.headers.get("content-type") ?? undefined };
}

async function subir(url, gz, meta) {
  const tmp = join(CARPETA, "subida.gz");
  writeFileSync(tmp, gz);
  await conReintentos(() =>
    run(process.execPath, [WRANGLER, "kv", "key", "put", url, "--path", tmp, "--namespace-id", namespaceId(), "--remote", "--metadata", JSON.stringify(meta)], {
      cwd: RAIZ,
      maxBuffer: 10 * 1024 * 1024,
    }),
  3);
}

const recursos = (await recursosBloqueados()).filter((r) => !SOLO || r.dataset.includes(SOLO));
log(`Inicio${PRUEBA ? " (prueba, sin subir)" : ""}: ${recursos.length} archivos de Energía y Minería en el catálogo.`);
const cuenta = { subidos: 0, sinCambios: 0, grandes: 0, errores: 0 };

for (const rec of recursos) {
  const previo = estado[rec.url];
  try {
    const h = await conReintentos(() => cabecera(rec.url), 3);
    if (!h.ok) throw new Error(`HTTP ${h.status}`);
    if (h.bytes && h.bytes > MAX_ORIGINAL) {
      cuenta.grandes++;
      estado[rec.url] = { ...previo, demasiadoGrande: h.bytes };
      continue;
    }
    // Sin cambios según el servidor: no hace falta bajarlo.
    if (previo?.subido && ((h.etag && h.etag === previo.etag) || (h.modificado && h.modificado === previo.modificado && h.bytes === previo.bytes))) {
      cuenta.sinCambios++;
      continue;
    }
    const { buf, ct } = await conReintentos(() => bajar(rec.url), 2);
    if (buf.length > MAX_ORIGINAL) {
      cuenta.grandes++;
      estado[rec.url] = { ...previo, demasiadoGrande: buf.length };
      continue;
    }
    const sha = createHash("sha256").update(buf).digest("hex");
    if (previo?.subido && previo.sha === sha) {
      cuenta.sinCambios++;
      estado[rec.url] = { ...previo, etag: h.etag, modificado: h.modificado, bytes: buf.length };
      continue;
    }
    const gz = gzipSync(buf, { level: 9 });
    if (gz.length > MAX_COMPRIMIDO) {
      cuenta.grandes++;
      estado[rec.url] = { ...previo, demasiadoGrande: buf.length };
      continue;
    }
    const descargado = new Date().toISOString();
    if (!PRUEBA) await subir(rec.url, gz, { descargado, ct, bytes: buf.length });
    estado[rec.url] = { subido: descargado, sha, etag: h.etag, modificado: h.modificado, bytes: buf.length, gz: gz.length, dataset: rec.dataset };
    cuenta.subidos++;
    log(`copiado ${(buf.length / 1048576).toFixed(1)} MB → ${(gz.length / 1048576).toFixed(1)} MB  ${rec.dataset} | ${rec.nombre}`);
    if (!PRUEBA) guardarEstado();
  } catch (err) {
    cuenta.errores++;
    log(`ERROR ${rec.url}: ${err.message}`);
  }
}
if (!PRUEBA) guardarEstado();
// Marca de la corrida completa (no con --solo): el Worker la muestra como "verificada" y la prueba diaria avisa si envejece.
if (!PRUEBA && !SOLO && cuenta.errores < recursos.length / 2) {
  const marca = join(CARPETA, "marca.txt");
  writeFileSync(marca, "ok");
  await conReintentos(() =>
    run(process.execPath, [WRANGLER, "kv", "key", "put", "__ultima_corrida", "--path", marca, "--namespace-id", namespaceId(), "--remote", "--metadata", JSON.stringify({ descargado: new Date().toISOString() })], { cwd: RAIZ }),
  3);
}
log(
  `Fin: ${cuenta.subidos} copiados, ${cuenta.sinCambios} sin cambios, ${cuenta.grandes} demasiado grandes (más de 150 MB o 25 MB comprimidos), ${cuenta.errores} con error.`,
);

// Con los archivos al día, recalcula los panoramas de industrias que el conector entrega ya hechos (scripts/panoramas.mjs).
if (!PRUEBA && !SOLO) {
  try {
    const { stdout } = await run(process.execPath, [join(RAIZ, "scripts", "panoramas.mjs")], { cwd: RAIZ, maxBuffer: 10 * 1024 * 1024 });
    log(stdout.trim());
  } catch (err) {
    log(`ERROR al calcular los panoramas: ${(err.stdout || "") + err.message}`);
  }
}
