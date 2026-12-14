# TARS HUD

**Un hub espacial local para tus sistemas de agentes de IA.** Hablas con un solo asistente, por voz o por texto, y él
delega cada trabajo al equipo adecuado: agentes personales que leen tu correo, calendario y reuniones, agentes de
código que planifican, programan, prueban y revisan cambios, o sistemas multiproyecto como CASE con vaults y espacios
aislados. Los ves trabajar en directo alrededor de un núcleo 3D animado sobre una interfaz **Abyssal Glass**.

[Read in English](README.md)

![Interfaz principal de TARS HUD: tema Abyssal Glass, núcleo 3D, barra de sistemas, pastilla de proyecto y órdenes recientes](docs/hud-home.png)

## Qué incluye

- **Una conversación, varios sistemas de agentes.** TARS (el orquestador) decide qué sistema debe hacer cada trabajo,
  lo delega y te informa del resultado. Nunca hace el trabajo él mismo.
- **Flujo orbital en directo.** Cuando un sistema trabaja, el núcleo 3D se encoge y el flujo se despliega a su
  alrededor: el sistema en la órbita interior y sus agentes en la exterior, con pulsos de luz por las conexiones. Al
  pasar el ratón por cualquier nodo ves qué está haciendo.
- **Salud de órdenes y juez sin coste.** El HUD sigue cada orden delegada leyendo procesos y transcripciones (nunca
  llamando al modelo): distingue trabajo activo, procesos largos en curso (`Waiting on pytest · 2 min`), silencios sin
  actividad, procesos caídos y cortes por límite de uso, y ejecuta automáticamente el `verify_command` del sistema
  tras un `STATUS: DONE`.
- **Vista multiproyecto (conector CASE).** Los sistemas con varios proyectos aislados tienen un selector siempre
  visible en la cabecera y un tablero completo de solo lectura (Kanban por estado, reglas, acciones del hub, órdenes,
  repositorios, agentes en directo, diario e investigación). Incluye datos ficticios de ejemplo para probarlo sin
  instalar ningún sistema externo.
- **Modular y local.** Cada sistema es una carpeta con un `system.toml` y un proyecto de Claude Code. Tus sistemas
  privados y ajustes de máquina van en `config.local.toml` (ignorado por git).
- **Voz y teclado.** Mantén `Espacio` para hablar (Web Speech API), respuestas habladas silenciables al instante (`M`)
  y paleta de comandos (`Ctrl K`).
- **Seguro por defecto.** Solo escucha en `127.0.0.1`, rechaza orígenes externos, aplica hooks de seguridad en cada
  sistema y pide confirmación en el HUD para herramientas no preautorizadas.

## Recorrido por la interfaz

### Flujo de agentes en directo y vista dividida

Al delegar un encargo, el flujo se ilumina alrededor del núcleo; en pantallas anchas, al iniciar una conversación la
interfaz pasa suavemente a pantalla dividida con los sistemas y órdenes a la izquierda.

![TARS delegando en el asistente personal: el agente de correo se ilumina alrededor del núcleo](docs/hud-flow.png)

![La respuesta en pantalla dividida, con los sistemas y los encargos a la izquierda](docs/hud-answer.png)

### Tablero multiproyecto y Kanban (CASE)

Abre el espacio de proyectos desde el botón **Tablero CASE** de la cabecera o desde la tarjeta del sistema: proyectos
agrupados por vault, reglas activas, tarea en curso, órdenes delegadas, Kanban de 4 columnas, repositorios, agentes en
vivo, diario e investigación.

![Vista multiproyecto CASE en Abyssal Glass: vaults, reglas, tablero Kanban, órdenes y agentes](docs/hud-projects.png)

### Selector de proyecto y paleta de comandos

Cambia de proyecto activo desde la pastilla superior sin salir de la conversación, o pulsa `Ctrl K` para buscar
acciones, proyectos, órdenes del hub y atajos de la interfaz.

![Selector de proyectos agrupado por vault](docs/hud-picker.png)

![Paleta de comandos (Ctrl K) con sugerencias, acciones de proyecto y atajos](docs/hud-palette.png)

## Arquitectura

```mermaid
flowchart LR
    Tu["Tú<br/>voz o texto"] --> HUD["TARS HUD<br/>React + FastAPI en 127.0.0.1"]
    HUD <-->|Claude Agent SDK| TARS["TARS<br/>orchestrator/"]
    TARS -->|delegate.py| P["Asistente personal<br/>systems/personal"]
    TARS -->|delegate.py| C["Agentes de código<br/>systems/code"]
    TARS -->|delegate.py --project / --hub| K["Sistema multiproyecto<br/>p. ej. CASE (repo externo)"]
    P --> PA["Correo · Calendario · Reuniones"]
    C --> CA["Plan · Código · Tests · Revisión"]
    K --> KA["PM · Developer · Code Review · Git · …"]
    P & C & K -.->|transcripciones, estado y PIDs, solo lectura| HUD
```

- **`orchestrator/`** — Proyecto de Claude Code de TARS (`CLAUDE.md`, permisos, hook de seguridad) y
  `scripts/delegate.py`, que lanza `claude -p`, registra PID y sesión en `orchestrator/registry/`, analiza el JSON
  completo + la línea `STATUS:` y ejecuta `verify_command`.
- **`systems/<id>/`** — Un proyecto de Claude Code por sistema: `system.toml` (nombre, icono, agentes, verificación y
  comandos de proyecto opcionales), `CLAUDE.md`, `.claude/agents/*.md` y `.claude/settings.json`.
  - Incluye **Asistente personal** (`systems/personal`), **Agentes de código** (`systems/code`) y un conector opcional
    para **CASE** (`systems/case`, un proyecto independiente que se enlaza mediante `config.local.toml`).
- **`server/`** — Backend FastAPI + WebSocket:
  - `session.py`: sesión persistente con TARS mediante el Claude Agent SDK con streaming y avisos de permiso.
  - `flow.py`: lector de solo lectura de las transcripciones de Claude Code (subagentes y skills) para el flujo vivo.
  - `orders.py` y `shared/procs.py`: calcula salud de órdenes, silencios, espera en herramientas y procesos caídos.
  - `projects.py`: consulta `status_command` (validado contra `server/schemas/case_status.schema.json`), filtra rutas
    locales y usa `server/sample/case_status.json` si el sistema externo no está instalado.
- **`frontend/`** — React 19, Vite, Tailwind v4, componentes Liquid Glass y núcleo 3D en Canvas (`lib/core.ts`).

## Requisitos

- [Claude Code](https://docs.claude.com/en/docs/claude-code) instalado y con la sesión iniciada (`claude` en el PATH).
  TARS usa tu propia cuenta de Claude; el consumo cuenta como cualquier sesión normal de Claude Code.
- Python 3.11 o superior.
- Node.js 18 o superior (para la interfaz web y los hooks de seguridad).
- Opcional: la CLI de GitHub (`gh`), para que los agentes de código puedan abrir pull requests.

## Puesta en marcha

```bash
git clone https://github.com/PhantomK02/tars_HUD.git
cd tars_HUD
```

**1. Marca la carpeta como de confianza una vez.** Ejecuta `claude` en la raíz del repositorio, acepta el aviso de
confianza y sal. Claude Code ignora permisos y hooks hasta confiar en la carpeta, y sin ellos los sistemas delegados
no pueden ejecutar sus herramientas (tests, git…).

**2. Arranca el HUD.**

```powershell
# Windows (PowerShell o doble clic en start.bat)
.\start.ps1
```

```bash
# macOS / Linux
./start.sh
```

La primera ejecución crea `.venv`, instala las dependencias de Python y Node y compila la interfaz web. Después abre
<http://127.0.0.1:8770>.

**3. Pruébalo nada más clonarlo.** Pulsa una sugerencia o pregunta:

- «¿Qué tengo hoy?»
- «Resume mi correo: ¿qué necesita respuesta?»
- «Añade modo oscuro a la web de ejemplo, con tests.»

El asistente personal lee los datos de ejemplo en `systems/personal/data/` y los agentes de código trabajan sobre la
web de ejemplo en `systems/code/workspace/portfolio/`.

También puedes delegar desde terminal: `python orchestrator/scripts/delegate.py --list`.

## Atajos de teclado

| Atajo | Acción |
|---|---|
| `Ctrl K` / `⌘ K` | Abrir / cerrar la paleta de comandos |
| `Espacio` (mantener, fuera del cuadro de texto) | Pulsar para hablar |
| `Enter` / `Mayús+Enter` | Enviar mensaje / salto de línea |
| `M` | Silenciar / activar la voz |
| `Esc` | Cerrar modal o panel, o detener a TARS si está respondiendo |

## Configuración y ajustes locales

Los valores por defecto viven en `config.toml` (puerto, modelos, timeout, idioma de voz). Tus ajustes locales,
sistemas privados y personalizaciones van en **`config.local.toml`** (ignorado por git, se fusiona sobre `config.toml`):

```toml
# config.local.toml (ignorado por git)

[voice]
lang = "es-ES"

[orchestrator]
# Reglas privadas opcionales añadidas al prompt de TARS en esta máquina
local_instructions = "../mi-tars-privado/orchestrator.md"

[systems]
# Cargar sistemas de agentes privados fuera de este repositorio
extra = ["../mi-tars-privado/systems"]
# Ocultar sistemas de ejemplo en tu máquina sin modificar el repositorio
disabled = ["personal", "code"]

[systems.case]
# Conectar un repositorio independiente de CASE en esta máquina
system_dir = "C:/ruta/a/CASE"
```

## Usa tus propios datos

- **Correo y calendario.** Sustituye los ficheros Markdown en `systems/personal/data/` (`inbox/`, `calendar.md`,
  `meetings/`), o copia `systems/personal/.mcp.json.example` a `.mcp.json` (ignorado por git) para conectar servidores
  MCP reales de correo y calendario.
- **Tu propio repositorio.** En `systems/code/system.toml`, apunta `workspace` a tu proyecto y pon en `verify_command`
  su batería de tests. Si vive fuera de `tars_HUD`, añádelo a `additionalDirectories` y permite el comando de tests en
  `systems/code/.claude/settings.json`.

## Añade tu propio sistema

1. Crea `systems/<id>/` (o en una carpeta privada listada en `[systems] extra` de `config.local.toml`) con:
   - `system.toml` (ver el ejemplo en el [README en inglés](README.md#add-your-own-system)): nombre, descripción,
     icono, orden y lista de agentes.
   - `CLAUDE.md`: rol, flujo de trabajo y regla de cierre `STATUS:`.
   - `.claude/agents/<agente>.md`: un fichero por subagente (nombre, descripción, herramientas, modelo).
   - `.claude/settings.json`: comandos preautorizados y hook de seguridad (`shared/guard.mjs` tiene las reglas comunes).
2. Reinicia el HUD. TARS verá el sistema nuevo en su contexto y en `delegate.py --list`.

## Estados de las órdenes y juez de verificación

El HUD calcula el estado de cada orden delegada a partir de ficheros y procesos (nunca llamando al modelo):

| Estado | Cuándo |
|---|---|
| Working | El proceso vive y ha tenido actividad reciente |
| Waiting on `pytest` · 2 min | Hay una herramienta o comando en segundo plano en marcha: no es un cuelgue |
| No activity | Vivo, sin herramientas abiertas y sin actividad durante `quiet_minutes` (5 min por defecto) |
| Crashed | Figura en curso pero el proceso ya no existe (comprobado por PID y hora de inicio) |
| Interrupted | Cortado por límite de uso, máximo de turnos, error de ejecución o timeout |
| Finished without confirming | La salida no incluye la línea de cierre `STATUS:` |
| Blocked / Needs confirmation | El sistema cerró con `STATUS: BLOCKED` o `STATUS: NEEDS_CONFIRMATION` |
| Done / Verified / Verification failed | `STATUS: DONE`, seguido de `verify_command` sin llamar a ningún modelo |
| Done · no verification configured | La comprobación corrió sin nada que verificar (p. ej. todos los repos omitidos) |
| Done · verification not run | La comprobación devolvió un error de configuración (`verify_error_codes`) |

`STATUS: DONE` significa que la orden terminó — nunca cambia el estado de una tarea en CASE (solo el usuario marca
tareas como hechas). Dos avisos de Claude Code se muestran con su solución: una carpeta sin confianza (abrir `claude`
allí una vez y aceptar) y una sesión a punto de caducar o caducada (ejecutar `claude setup-token` para trabajos sin
supervisión).

```toml
# system.toml
verify_command = 'node --test "workspace/portfolio/tests/*.test.mjs"'   # o lista con {system_dir}, {project}, {task}
verify_timeout = 300
verify_error_codes = []
quiet_minutes = 5
```

Tests (sin red ni modelo): `python -m unittest discover -s tests`. Con `CASE_DIR` apuntando a una copia de CASE,
también ejecuta tests de integración contra sus comandos reales `status` y `workspace`.

## Sistemas con proyectos (integración con CASE)

Los sistemas que gestionan varios proyectos aislados lo declaran en su `system.toml` (`systems/case/system.toml` es el
adaptador de referencia para el proyecto independiente CASE):

```toml
system_dir = ""
workspace_command = ["python", "{system_dir}/scripts/case.py", "workspace", "--project", "{project}"]
hub_command = ["python", "{system_dir}/scripts/case.py", "hub"]
requires_project = true
project_env = "CASE_PROJECT"
plugin = "case"
plugin_dir = "{system_dir}/plugin"
status_command = ["python", "{system_dir}/scripts/case.py", "status", "--json"]
status_sample = "../../server/sample/case_status.json"
status_schema = "../../server/schemas/case_status.schema.json"
```

- **Pastilla de proyecto activo:** siempre visible en la cabecera (`◆ CASE · billing-api ▾`). El HUD la inyecta en
  cada mensaje a TARS, y TARS delega con `--project <slug>` (o `--hub` para briefings globales).
- **Tablero de solo lectura:** se refresca cada 60 s (cada 10 s con la vista abierta). Las rutas locales nunca llegan
  al navegador. Solo se usan datos reales cuando `status_command` sale con código `0` y cumple el esquema; si no, se
  muestran datos ficticios marcados como **EJEMPLO** y se indica a TARS que no delegue en él.
- **Skills y subagentes:** ilumina cada agente tanto si se lanza con `Agent` o `Skill` (quitando el prefijo `plugin:`)
  como mediante `match_description` para subagentes genéricos.

## Seguridad

- Solo escucha en `127.0.0.1` y rechaza peticiones desde otros orígenes.
- TARS solo escribe dentro de `orchestrator/`. Cada sistema aplica su propio hook (solo borradores en correo; solo su
  workspace, sin force-push ni push a `main`/`master` en código).
- Las herramientas no preautorizadas requieren tu aprobación desde el HUD.
- El HUD nunca llama al modelo por su cuenta; los paneles se actualizan leyendo ficheros y procesos locales. La
  única excepción: cuando termina una orden que TARS lanzó en segundo plano, TARS tiene un turno para contar el
  resultado sin que se lo pidas (solo con el HUD abierto; `report_finished = false` en `[orchestrator]` lo
  desactiva).

Los hooks son barandillas, no un sandbox. Revisa cada `settings.json` antes de apuntar los agentes de código a
repositorios reales.

## Desarrollo

```bash
# backend (permite el origen del servidor dev de Vite)
TARS_HUD_DEV=1 .venv/bin/python server/app.py

# frontend con recarga en caliente en http://127.0.0.1:5173
cd frontend && npm run dev
```

## Créditos

- Componentes [Liquid Glass UI](https://github.com/bilalgursen/liquid-glass) (`frontend/src/components/liquid-glass/`).
  MIT, © 2026 Bilal Abdullah Gürşen.
- [UI SDK](https://github.com/vercel-labs/ui) de Vercel Labs.
- [React](https://react.dev), [Vite](https://vite.dev) y [Tailwind CSS](https://tailwindcss.com).
- Iconos [Iconoir](https://iconoir.com) (MIT).
- Fuentes [Inter](https://rsms.me/inter/) y [Space Grotesk](https://github.com/floriankarsten/space-grotesk) (SIL Open
  Font License), incluidas con Fontsource.
- [FastAPI](https://fastapi.tiangolo.com) y [Uvicorn](https://www.uvicorn.org).
- [Claude Agent SDK](https://docs.claude.com/en/docs/agent-sdk/overview) y Claude Code.

Vídeo de presentación: [Higgsfield](https://higgsfield.ai), [Playwright](https://playwright.dev),
[FFmpeg](https://ffmpeg.org) y música original generada con código.

El diseño es original. «TARS» es solo el nombre del asistente; este proyecto no tiene relación con ninguna película ni
estudio.

## Licencia

[MIT](LICENSE)
