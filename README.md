# datosgobar-mcp

[![Pruebas](https://github.com/FlorenciaAcu/datosgobar-mcp/actions/workflows/pruebas.yml/badge.svg)](https://github.com/FlorenciaAcu/datosgobar-mcp/actions/workflows/pruebas.yml)
[![Prueba diaria](https://github.com/FlorenciaAcu/datosgobar-mcp/actions/workflows/prueba-diaria.yml/badge.svg)](https://github.com/FlorenciaAcu/datosgobar-mcp/actions/workflows/prueba-diaria.yml)
[![Licencia MIT](https://img.shields.io/badge/licencia-MIT-blue.svg)](LICENSE)
[![datosgobar-mcp en Glama](https://glama.ai/mcp/servers/FlorenciaAcu/datosgobar-mcp/badges/score.svg)](https://glama.ai/mcp/servers/FlorenciaAcu/datosgobar-mcp)

Servidor MCP para consultar el portal de datos abiertos del Estado argentino, [datos.gob.ar](https://datos.gob.ar), sus APIs de Series de Tiempo y Georef, y los datos del INDEC desde su API oficial, desde Claude, ChatGPT o cualquier cliente MCP. Cada respuesta trae la fuente y la fecha del dato.

Versión 0.7.0. Proyecto independiente, no oficial.

## Uso rápido

El conector está publicado y no necesita cuenta ni clave:

```
https://datos.florenciaux.com/mcp
```

- **Claude (web y escritorio):** Configuración → Conectores → Agregar conector personalizado, con esa URL y el nombre `datos.gob.ar`.
- **ChatGPT, Codex y Cursor:** pasos en <https://www.florenciaux.com/mcp-datosgobar>.
- **Claude Code:**

```bash
claude mcp add --transport http datosgobar https://datos.florenciaux.com/mcp
```

Habla el protocolo MCP 2026-07-28 y también el de 2025, sin sesiones (SDK v2 de `@modelcontextprotocol/server`).

## Qué puede hacer

| Herramienta | Para qué sirve |
|---|---|
| `listar_catalogo` | Temas u organismos del portal, con la cantidad de datasets |
| `buscar_datasets` | Búsqueda por texto, con filtros por tema, organismo y formato. Con orden `recientes` o `creados`, muestra las novedades del portal. En petróleo y minería suma fuentes oficiales de provincias: las áreas hidrocarburíferas de Neuquén (operador y socios de cada área) y el padrón de minas de San Juan (titular y minerales) |
| `ver_dataset` | Detalle de un dataset: periodicidad, cobertura y recursos (archivos) |
| `leer_recurso` | Lee CSV, XLSX y ZIP con CSV adentro, con filtros y conteo. Agrupa y calcula sumas, promedios, mínimos, máximos y conteos en el servidor, y puede quedarse solo con el período más reciente. Los CSV (también dentro de un ZIP) se leen en streaming, sin descargarlos completos |
| `panorama_sector` | Cifras más recientes de una industria estratégica, con comparación anual y fuente: petróleo y gas (incluidas la inversión prevista por empresa, las fracturas de pozos, las empresas de servicios de cada zona y los proveedores con nombre del registro nacional de proveedores, de 2021), combustibles, minería (incluidos litio, la cartera de proyectos, empresas de servicios de cada zona, proveedores con nombre y a quién les compran las mineras), electricidad y renovables, y telecomunicaciones. Se puede filtrar por provincia |
| `perfil_lugar` | Perfil de una ciudad, departamento o provincia y, si se pide, de un rubro en ese lugar: competidores y habitantes por cada uno (comparado con la provincia, el país y departamentos parecidos), empleo registrado, salario mediano llevado a hoy y tendencia reciente. Entiende nombres comunes de rubros ("panadería", "software") y avisa si el nombre del lugar se repite |
| `datos_indec` | Datos del INDEC directo de su API oficial (Catálogo API-INDEC): IPC por región y rubro, canastas básicas, salarios, pobreza, mercado de trabajo, EMAE, producción industrial, costo de la construcción, precios mayoristas, comercio exterior y población. Suele tener el último dato antes que la API de Series de Tiempo. Lista y describe las tablas sin token; para traer datos usa un token del INDEC (la versión por URL ya lo tiene) |
| `buscar_series` | Busca series de tiempo oficiales (IPC, tipo de cambio, EMAE…) |
| `obtener_series` | Valores de series: rango, últimos N, variación mensual o interanual, cambio de frecuencia |
| `buscar_codigos` | Traduce actividades (CLAE de AFIP y letra de sector) y departamentos a los códigos de los datos de empleo, salarios y establecimientos del CEP XXI, y al revés |
| `ajustar_por_inflacion` | Lleva montos en pesos de distintas fechas a pesos de una misma fecha con el IPC del INDEC |
| `georef_ubicar` | Convierte coordenadas en provincia, departamento y municipio |
| `georef_normalizar` | Normaliza nombres de lugares y direcciones al formato oficial, con id y centroide |

**Preguntas guiadas** (prompts de MCP, en las apps que los muestran): `por_donde_empezar`, `evaluar_un_negocio`, `conocer_un_lugar`, `comparar_lugares`, `buscar_clientes` e `informe_de_industria`.

Ejemplos de preguntas que resuelve:

- "¿Cómo está Villa María para abrir una panadería?"
- "¿De qué vive Rafaela?"
- "¿Cuál es el precio promedio de la nafta súper en Córdoba según el dataset de surtidores?"
- "Traeme la inflación interanual de los últimos 12 meses."
- "¿Cuánto oro y plata exportó Argentina en 2024?"
- "Quiero invertir en Vaca Muerta: ¿cómo viene la producción de Neuquén y quiénes son las principales operadoras?"
- "¿Qué provincias tienen menos conexión a internet fija?"
- "¿Qué datasets de salud publica el Ministerio y cuáles están en CSV?"

## Instalación local

Requiere Node.js 20 o superior.

```bash
npm install
npm run build
npm test        # prueba de humo contra las APIs reales
```

### Token del INDEC (opcional)

`datos_indec` necesita un token personal y gratuito para traer datos: registrate en [api.indec.gob.ar](https://api.indec.gob.ar), generá el token desde tu perfil y pasalo en la variable de entorno `INDEC_API_TOKEN`. Vence a los seis meses. Sin token, el resto de las herramientas funciona igual. La versión por URL ya tiene uno configurado.

### Claude Code

```bash
claude mcp add datosgobar -- node <ruta>/datosgobar-mcp/dist/index.js
# con token del INDEC:
claude mcp add datosgobar --env INDEC_API_TOKEN=<tu_token> -- node <ruta>/datosgobar-mcp/dist/index.js
```

### Claude Desktop

En `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "datosgobar": {
      "command": "node",
      "args": ["<ruta>/datosgobar-mcp/dist/index.js"],
      "env": { "INDEC_API_TOKEN": "<tu_token, opcional>" }
    }
  }
}
```

## Versión por URL

El mismo servidor funciona por HTTP (`src/handler.ts`, Streamable HTTP sin sesiones). Tiene límites más bajos que la versión local: hasta 50 MB y 45 segundos por lectura, y 25 MB para los XLSX, que se cargan completos en memoria.

**Publicada en Cloudflare Workers:** `https://datos.florenciaux.com/mcp`. La dirección anterior, `https://mcp-datosgobar.florenciaux.com/mcp`, sigue funcionando. Fuera de Argentina, datos.gob.ar responde con error o con la versión anterior de su catálogo: ahí el conector busca en su propia copia diaria del catálogo y lo avisa en la respuesta.

**Límite de pedidos** (Workers Rate Limiting, configurado en `wrangler.toml` y `src/worker.ts`). Al pasarse, `/mcp` responde 429 con `Retry-After`:

- 60 por minuto por IP. Con IPv6 se cuenta por bloque `/64`, porque cada conexión puede cambiar de dirección dentro de su bloque.
- 600 por minuto en total para las IPs de salida de Anthropic (`160.79.104.0/21` y `153.61.208.0/20`), que comparten todas las personas que usan el conector desde claude.ai. Si Anthropic cambia esas IPs, hay que actualizar `RANGOS_ANTHROPIC` en `src/worker.ts`.
- El contador es aproximado (verificado el 19/12/2026: en una ráfaga de 200 pedidos en 13 segundos pasaron 117). Frena abusos; no mide con precisión.

Para publicarla: `npm run deploy`. Antes de publicar compila y corre la prueba local; si falla, no publica. Después de publicar prueba la versión en línea (`npm run test:prod`). Usa `wrangler.toml` y `src/worker.ts`. La página de presentación vive en el portfolio, en <https://www.florenciaux.com/mcp-datosgobar>. La raíz del subdominio es una página propia, con su ícono (`assets/`), para que los servicios de favicon no tomen el del portfolio. Para probarla: `MCP_URL=<url>/mcp npm test`. En local: `node test/serve-local.mjs` y `MCP_URL=http://localhost:8787/mcp npm test`.

**Controles automáticos (GitHub Actions):**

- `pruebas.yml`: en cada cambio subido a `main`, compila, arma el Worker sin publicarlo y corre la prueba local.
- `prueba-diaria.yml`: todos los días a las 8:00 (hora de Argentina) prueba la versión publicada. Si falla, GitHub avisa por mail. Si se cae un portal del Estado, queda como aviso y no manda mail, salvo en la búsqueda, el listado y el detalle de datasets: esos tienen copia propia y tienen que responder siempre. También falla si la copia del catálogo tiene más de 3 días. También se puede correr a mano desde la pestaña Actions.
- Los registros de pedidos y errores se ven en Cloudflare, en Workers > datosgobar-mcp > Observability.

**Acceso desde la nube (verificado el 19/12/2026):** algunos servidores del Estado responden distinto a pedidos que vienen de la nube.

| Servicio | Cloudflare Workers | Vercel (Washington y San Pablo) | Conexión en Argentina |
|---|---|---|---|
| Catálogo (`datos.gob.ar`) | Funciona si quien consulta está en Argentina. Desde afuera, error 502 (31/12/2026): se lee la copia diaria | 15 a 50 s, con el catálogo del portal anterior | Funciona |
| Series y Georef (`apis.datos.gob.ar`) | Funciona | Funciona | Funciona |
| CSV de infra.datos, datos.jus, obraspublicas, renaper, transporte | Funciona | No probado | Funciona |
| ZIP y XLSX de infra.datos, datos.jus y datos.salud | Funciona | No probado | Funciona (en la versión local, datos.salud necesita el certificado de `src/certificados.ts`) |
| CSV de datos.energia, www.energia, mecon | Error 522: no aceptan conexiones de fuera de Argentina. Se leen de la copia diaria | Falla | Funciona |
| CSV de www.economia.gob.ar | Error 522 | Falla | Falla: el certificado TLS no corresponde al dominio |

**Conteo anónimo de uso.** `src/uso.ts` registra en Workers Analytics Engine solo qué app se conecta (el nombre que ella misma informa), qué herramienta se usa, en `panorama_sector` qué industria, si la consulta salió bien o con error y cuánto tardó. No guarda el texto de las preguntas ni de los errores, otros argumentos, la IP ni nada que identifique a una persona; Cloudflare lo conserva tres meses. Las pruebas automáticas mandan el encabezado `x-datosgobar-prueba` y no se cuentan. `npm run uso` muestra el resumen (necesita un token de Cloudflare con permiso de lectura de Account Analytics en `.env.uso`; no va en `.env` porque wrangler lo tomaría en lugar de tu sesión). claude.ai reutiliza conexiones, así que la cifra fiel es la de consultas a herramientas.

**Copia diaria del catálogo.** datos.gob.ar decide qué responder según el país de quien consulta, y las consultas de claude.ai y otros asistentes web salen de servidores en otros países. Del 29 al 31/12/2026 todas esas búsquedas dieron error 502, mientras que desde Argentina el portal funcionaba. Por eso `scripts/espejo.mjs`, que ya recorre el catálogo completo una vez por día, guarda también una copia (`scripts/catalogo.mjs`, `src/catalogo.ts`): un índice para buscar y 64 fragmentos con el detalle, unos 7 MB en total. Fuera de Argentina, `buscar_datasets`, `listar_catalogo`, `ver_dataset` y `leer_recurso` con `recurso_id` usan la copia; desde Argentina consultan el portal y usan la copia solo si está caído. La respuesta dice que es una copia y de qué fecha. El orden de los resultados se parece al del portal, pero no es idéntico. Si el catálogo se achica a menos de la mitad de un día para el otro, se conserva la copia anterior. La primera copia, o una a mano, se hace con `npm run catalogo` desde Argentina. La versión local no tiene copia: siempre consulta el portal.

**Copia diaria de Energía y Minería.** Como esos servidores solo responden dentro de Argentina, `scripts/espejo.mjs` corre una vez por día desde una conexión en Argentina (tarea programada), baja cada archivo tal cual, lo comprime y lo guarda en Workers KV con la URL original como clave. Solo sube lo que cambió. El Worker lee esa copia (`src/espejo.ts`) y la respuesta lo avisa con la fecha de la copia y de la última verificación. No se copian los archivos de más de 150 MB (como los históricos de producción por pozo). La prueba diaria falla si la última verificación tiene más de 3 días.

**Panoramas ya calculados.** Calcular un panorama lee varios archivos a la vez y, en Cloudflare, puede pasarse del límite de CPU y memoria de un pedido. Por eso `scripts/panoramas.mjs` los calcula al final de la copia diaria y después de cada publicación, con el mismo código del conector, para el total del país y cada provincia, y los guarda en KV (solo los que cambiaron). Los archivos de Energía y Economía los lee de la copia diaria, la misma que entrega el conector, para no volver a bajarlos de un servidor inestable; si la copia tiene más de 36 horas o falla, lee el original, con hasta 3 intentos y el motivo de cada falla en el registro. El conector entrega esos (con el campo `calculado`) si son de su misma versión y tienen hasta 3 días; si no, calcula en vivo como antes. La prueba diaria avisa si dejan de actualizarse. El registro de proveedores (REDEPRO) es la excepción: si su portal no responde, se usa la última lectura guardada, con su fecha en `copia_descargada`, porque el archivo no cambia desde 2021.

**Datos para el tablero de industrias.** `GET https://datos.florenciaux.com/api/panorama?sector=petroleo_gas&provincia=Neuquén` entrega en JSON esos mismos panoramas ya calculados, con la serie de evolución de cada indicador que la tiene (24 meses, 8 trimestres o 10 años). Se puede leer desde cualquier sitio, se guarda una hora en caché y tiene el mismo límite de pedidos por IP que el conector. Nunca calcula en vivo: si el último cálculo tiene más de 3 días lo entrega igual, con `desactualizado: true`, para que quien lo muestre avise. El asistente no recibe la serie en `panorama_sector`, para no alargar la respuesta.

`GET https://datos.florenciaux.com/api/copia?dataset=precios-en-surtidor` entrega la copia diaria completa de un archivo de Energía, sin modificarla, para los listados de empresas del tablero. Solo tres datasets: `precios-en-surtidor`, `generacion-electrica-centrales-de-generacion` y `centrales-energia-renovables` (`COPIAS_PUBLICAS`). Los encabezados `X-Copia-Descargada` y `X-Copia-Verificada` dicen cuándo se bajó ese contenido y cuándo se comparó por última vez con el original.

Cuando un archivo no se puede leer desde la nube ni tiene copia, `leer_recurso` lo explica y sugiere la versión local. Vercel también se probó: desde Washington y San Pablo los servidores del Estado tampoco responden; la columna queda como registro.

## Decisiones de diseño

- **Lectura en streaming.** Muchos recursos son CSV grandes. `leer_recurso` corta la descarga cuando junta las filas pedidas o al llegar a `max_mb` (25 MB por defecto), e informa si el conteo es parcial.
- **ZIP sin descargarlo completo.** El ZIP se descomprime a medida que llega y se lee el primer CSV, o el que se pida con `archivo`; el índice del ZIP se pide aparte (con `Range`) para listar todos los archivos que trae. Se corta al descomprimir 10 veces `max_mb`, porque un ZIP chico puede traer un CSV enorme.
- **XLSX con un lector propio.** Se lee la hoja (la primera, o la que se pida con `hoja`) directo del XML, con [`fflate`](https://github.com/101arrowz/fflate) para descomprimir. No se usa el paquete `xlsx` de npm porque la versión publicada está desactualizada y tiene avisos de seguridad. El tipo de archivo se reconoce por sus primeros bytes, no por el formato que declara el catálogo.
- **Certificados incompletos.** datos.salud.gob.ar no envía su certificado intermedio y Node rechaza la conexión. La versión local lo agrega (`src/certificados.ts`).
- **Solo dominios del Estado (`*.gob.ar` y `*.gov.ar`).** El servidor no descarga URLs arbitrarias, y valida cada redirección, para no funcionar como proxy abierto. `gov.ar` lo usan varias provincias, como Neuquén, Mendoza y Río Negro.
- **Variaciones calculadas localmente.** La API de Series omite los últimos 12 meses cuando se le pide `percent_change_a_year_ago` (verificado en diciembre de 2026). Por eso `obtener_series` pide el nivel y calcula las variaciones, y la prueba de humo lo compara con el cálculo manual.
- **Series discontinuadas al final y series clave primero.** La búsqueda de la API suele rankear primero series discontinuadas, y para consultas como "ipc nacional nivel general" no devuelve la serie del INDEC. `buscar_series` pone primero 13 indicadores clave con ids verificados (`src/seriesClave.ts`) y deja las discontinuadas al final; una prueba controla que esos ids sigan vigentes.
- **Filtros sin tildes ni mayúsculas.** "Córdoba", "CORDOBA" y "cordoba" coinciden.
- **Industrias estratégicas.** `panorama_sector` (`src/sectores.ts`) lee archivos chicos y verificados de la Secretaría de Energía, la Secretaría de Minería y ENACOM y calcula en el servidor el último dato, la comparación con un año antes y rankings, cada cifra con su fuente. Los rankings de empresas y provincias traen el mismo mes un año antes y la variación, y un indicador aparte dice quiénes explican el cambio total: así el modelo no cruza dos meses a mano, que es donde se equivoca. Cada indicador falla por separado: si un archivo no responde, el resto se entrega y la respuesta dice qué faltó y por qué. Con provincia, filtra lo que tiene apertura provincial y explica lo que no. En combustibles usa la mediana de los precios con vigencia en los últimos 90 días, porque algunas estaciones dejan de actualizar su precio. `buscar_datasets` muestra primero los datasets clave del sector cuando la búsqueda es de una de estas industrias. La prueba diaria verifica que cada panorama se calcule completo y con datos recientes.
- **Lugares y rubros.** `perfil_lugar` (`src/lugares.ts`) cruza los archivos del CEP XXI de establecimientos (2022), puestos y salarios (hasta noviembre de 2023). Pesan entre 10 y 104 MB, pero están ordenados por fecha: se baja solo el final con `Range`. Los datos son por departamento, no por ciudad, y la respuesta lo dice. Los establecimientos se cuentan por rubro exacto; el empleo y los salarios solo existen por rama. Como lo local termina en 2023, se suma la tendencia de la provincia y del país, que es más nueva. Tres departamentos que cambiaron de código (Chascomús, Río Grande y Ushuaia) se convierten al código actual del INDEC. La población (`src/poblacion.ts`) se regenera con `node scripts/poblacion.mjs`.
- **De "panadería" a los códigos.** `src/rubros.ts` traduce los rubros más consultados a códigos CLAE con una lista escrita a mano; el resto se busca en el nomenclador, sin las exclusiones ("no incluye heladerías…"). La respuesta muestra qué actividades tomó, y las cercanas cuando un rubro se registra de varias formas.
- **Información, no filas.** `leer_recurso` agrupa y suma en el servidor (`agrupar_por`, `medidas`) y puede quedarse con el último período (`solo_ultimo_periodo`), para responder "empleo por sector en el último mes" sin mandar miles de filas al modelo.
- **Antigüedad explícita.** Las respuestas con fechas traen `datos_hasta` y `meses_de_antiguedad`, y avisan cuando el dato tiene más de 12 meses. Muchos archivos por departamento del portal terminan en 2023.
- **Inflación.** Comparar pesos de fechas distintas sin ajustar lleva a conclusiones falsas: `ajustar_por_inflacion` usa el IPC nacional del INDEC (desde diciembre de 2016).
- **Links de fuente.** Las respuestas traen `ficha_dataset` (la ficha en datos.gob.ar) y `descarga` o `descarga_csv`, y las instrucciones piden citarlos como links. La ficha de una serie se busca por título exacto en el catálogo: si no aparece, no se inventa. La prueba de humo verifica que todos los links sean de `*.gob.ar` y abran.
- **Caché.** Las respuestas del catálogo en vivo se guardan 1 hora (separadas por origen, porque fuera de Argentina el catálogo es otro), las series 3 horas y Georef 24 horas. En Cloudflare se usa la Cache API; en local, memoria.
- **Errores legibles.** Los errores (dataset inexistente, columna mal escrita, timeout) vuelven como texto para que el modelo pueda corregirse.

## Examen

`npm run examen` le hace a Claude 26 preguntas reales (`examen/preguntas.mjs`) con el conector como única herramienta y corrige las respuestas contra los archivos y las APIs originales, calculados por separado (`examen/fuentes.mjs`). Corrige un programa, no otra IA: revisa las cifras, la fecha, la fuente, la herramienta usada y que se aclare lo que el dato no dice. Usa Claude Code con la sesión de quien lo corre, así que gasta de su plan; por eso no corre solo. `node examen/correr.mjs --esperado` muestra las respuestas correctas sin preguntar nada.

## Limitaciones conocidas

- Lee CSV, XLSX y ZIP con CSV adentro. Los XLS antiguos, PDF, JSON y SHP quedan pendientes: con XLS y PDF devuelve un error que lo explica.
- Los XLSX no se pueden leer por partes: se descargan completos hasta `max_mb`.
- Los datos de `datos_indec` tienen licencia CC BY-SA 4.0: al reutilizarlos hay que citar «elaboración propia con base en datos del Catálogo API-INDEC». El conector no está afiliado al INDEC.
- La fecha `metadata_modificada` del catálogo no garantiza que los datos estén al día: hay que revisar la cobertura real.
- La API de Series responde a veces con 504. Hay reintentos, pero puede fallar igual.
- Los datos de empleo y salarios cubren el empleo registrado: no incluyen el empleo no registrado.
- Algunas fichas de series no se encuentran por título en el catálogo: en ese caso la respuesta trae solo el link de descarga.
- Ya existe [`argentina-mcp`](https://github.com/NicolasIppoliti/argentina-mcp), que cubre Georef y el catálogo. Este conector se diferencia por los panoramas de industrias estratégicas (`panorama_sector`), la lectura y el filtrado de archivos (CSV, XLSX y ZIP) y las series de tiempo.

## Ficha en Glama

El conector tiene [su ficha en Glama](https://glama.ai/mcp/servers/FlorenciaAcu/datosgobar-mcp). Ahí se pueden ver las herramientas y su puntaje de calidad, y probarlo en línea con [MCP Inspector](https://glama.ai/mcp/inspector) antes de instalarlo. También está en el [registro oficial de MCP](https://registry.modelcontextprotocol.io) como `io.github.FlorenciaAcu/datosgobar-mcp`.

## Licencia

MIT. Ver [LICENSE](LICENSE).
