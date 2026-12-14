# TARS HUD

**Un hub local para tus agentes de IA.** Hablas con un solo asistente, por voz o por texto, y él encarga cada
trabajo al equipo de agentes adecuado: agentes personales que leen tu correo, tu calendario y tus reuniones, o
agentes de código que planifican, programan, prueban y revisan un cambio. Los ves trabajar en directo alrededor de
un núcleo animado.

[Read in English](README.md)

![TARS delegando en el asistente personal: el agente de correo se ilumina alrededor del núcleo](docs/hud-flow.png)

![La respuesta en pantalla dividida, con los sistemas y los encargos a la izquierda](docs/hud-answer.png)

La interfaz y los agentes vienen en inglés. Para usarla en español, cambia `[voice] lang = "es-ES"` en
`config.toml` y escribe o habla en español: los agentes suelen responder en el idioma en que les hablas.

## Qué hace

- **Una conversación, varios sistemas de agentes.** TARS (el orquestador) decide qué sistema hace cada trabajo, se
  lo delega y te informa. Nunca hace el trabajo él mismo.
- **Flujo de trabajo en directo.** Cuando un sistema trabaja, el núcleo se encoge y el flujo se despliega a su
  alrededor: el sistema en la órbita interior y sus agentes en la exterior, con pulsos de luz por las conexiones.
  Al pasar el ratón por un nodo ves qué está haciendo.
- **Dos sistemas incluidos:**
  - **Asistente personal**: agentes de correo, calendario y reuniones. Resume tu día, detecta lo que necesita
    respuesta y saca tus tareas pendientes. Puede escribir borradores y nunca envía nada.
  - **Agentes de código**: agentes que planifican, programan, prueban y revisan. Implementan un cambio, pasan los
    tests, lo revisan y, si el proyecto es un repositorio git con remoto, abren una pull request.
- **Modular.** Un sistema es una carpeta con un `system.toml` y un proyecto de Claude Code. Añade el tuyo y aparece
  en el HUD.
- **Voz.** Pulsar para hablar (mantén Espacio) y respuestas habladas, con la Web Speech API del navegador.
- **Seguro por defecto.** Solo escucha en 127.0.0.1. Cada proyecto tiene un hook de seguridad, y las herramientas
  no preautorizadas necesitan tu permiso en el HUD.

## Cómo funciona

```mermaid
flowchart LR
    Tu["Tú<br/>voz o texto"] --> HUD["TARS HUD<br/>navegador + FastAPI en 127.0.0.1"]
    HUD <-->|Claude Agent SDK| TARS["TARS<br/>orchestrator/"]
    TARS -->|delegate.py| P["Asistente personal<br/>systems/personal"]
    TARS -->|delegate.py| C["Agentes de código<br/>systems/code"]
    P --> PA["Correo · Calendario · Reuniones"]
    C --> CA["Plan · Código · Tests · Revisión"]
    P & C -.->|transcripciones de Claude Code, solo lectura| HUD
```

- **`orchestrator/`** es el proyecto de Claude Code de TARS: su `CLAUDE.md` (papel y reglas), permisos, un hook de
  seguridad y `scripts/delegate.py`. Ese script ejecuta `claude -p "<encargo>"` dentro de la carpeta de un sistema
  y registra el encargo en `orchestrator/registry/`.
- **`systems/<id>/`** es un proyecto de Claude Code por sistema de agentes: `system.toml` (nombre, icono y agentes
  que muestra el HUD), `CLAUDE.md` (cómo trabaja el coordinador), `.claude/agents/*.md` (los subagentes) y
  `.claude/settings.json` (permisos y hook de seguridad).
- **`server/`** (FastAPI) mantiene una sesión con TARS mediante el Claude Agent SDK y la transmite al navegador por
  WebSocket. Sigue las transcripciones de Claude Code de los sistemas para dibujar el flujo y lee el registro de
  encargos, sin escribir nada ni llamar al modelo por su cuenta.
- **`frontend/`** (React 19, Vite, Tailwind v4) es el HUD: el núcleo animado en Canvas, el chat, la voz, la
  columna de sistemas, los encargos y una paleta de comandos (Ctrl K).

## Requisitos

- [Claude Code](https://docs.claude.com/en/docs/claude-code) instalado y con la sesión iniciada (`claude` en el
  PATH). TARS usa tu propia cuenta de Claude; el uso cuenta como cualquier sesión de Claude Code.
- Python 3.11 o superior.
- Node.js 18 o superior (para la interfaz y los hooks de seguridad).
- Opcional: la CLI de GitHub (`gh`), para que los agentes de código abran pull requests.

## Puesta en marcha

```bash
git clone https://github.com/PhantomK02/tars_HUD.git
cd tars_HUD
```

**1. Marca la carpeta como de confianza una vez.** Ejecuta `claude` en la raíz del repositorio, acepta el aviso de
confianza y sal. Claude Code ignora los permisos y los hooks de un proyecto hasta que su carpeta es de confianza, y
sin ellos los sistemas delegados no pueden usar sus herramientas (tests, git...).

**2. Arranca el HUD.**

```powershell
# Windows
.\start.ps1
```

```bash
# macOS / Linux
./start.sh
```

La primera vez crea el entorno de Python, instala las dependencias y compila la interfaz. Después abre
<http://127.0.0.1:8770>.

**3. Pruébalo.** Pulsa una sugerencia o pregunta:

- "What do I have today?" (¿Qué tengo hoy?)
- "Summarise my inbox: what needs a reply?" (Resume mi correo)
- "Add a dark mode to the portfolio site, with tests." (Añade modo oscuro a la web)

El asistente personal lee los datos de ejemplo de `systems/personal/data/` y los agentes de código trabajan sobre
la web de ejemplo de `systems/code/workspace/portfolio/`, así que todo funciona nada más clonarlo.

También puedes delegar desde una terminal: `python orchestrator/scripts/delegate.py --list`.

## Usa tus propios datos

**Correo y calendario.** Sustituye los ficheros de `systems/personal/data/` por los tuyos (en Markdown: un correo
por fichero en `inbox/`, un `calendar.md` semanal y una nota por reunión en `meetings/`), o conecta servicios
reales por MCP. Para eso, copia `systems/personal/.mcp.json.example` a `.mcp.json` (ignorado por git), añade los
servidores MCP de tu proveedor de correo y calendario y guarda sus credenciales en variables de entorno. Los
agentes usan las herramientas MCP si están disponibles y, si no, los ficheros locales.

**Tu propio repositorio.** En `systems/code/system.toml`, apunta `workspace` a tu proyecto y pon en
`verify_command` cómo se lanzan sus tests (los lanza el agente de tests, y TARS HUD los vuelve a lanzar tras un DONE
para verificar el trabajo). Si está fuera de la carpeta de TARS, añádelo a `additionalDirectories` en
`systems/code/.claude/settings.json` y añade allí su comando de tests a la lista de permitidos: las ejecuciones en
segundo plano no pueden pedir aprobación. Cuando el proyecto es un repositorio git propio con remoto y tienes `gh`,
los agentes trabajan en una rama `tars/<nombre>` y abren una pull request. Fusionarla te toca a ti.

## Añade tu propio sistema

1. Crea `systems/<id>/` con:
   - `system.toml` (ver el ejemplo del [README en inglés](README.md#add-your-own-system)): nombre, descripción,
     icono, orden y la lista de agentes.
   - `CLAUDE.md`: qué hace el sistema y cómo debe usar sus agentes el coordinador.
   - `.claude/agents/<agente>.md`: un fichero por subagente (nombre, descripción, herramientas, modelo).
   - `.claude/settings.json`: los comandos que puede ejecutar sin preguntar y un hook de seguridad (copia uno de
     los sistemas existentes; `shared/guard.mjs` tiene las reglas comunes).
2. Reinicia el HUD. TARS verá el sistema nuevo en su contexto y en `delegate.py --list`.

## Estados de las órdenes

El HUD muestra cómo va cada tarea delegada, calculado con ficheros y procesos (nunca preguntando a un modelo):

| Estado | Cuándo |
|---|---|
| Working | el proceso vive y ha hecho algo en los últimos minutos |
| Waiting on `npm test` · 6 min | sigue en marcha una herramienta (o un comando lanzado en segundo plano): no es un cuelgue |
| No activity | vivo, sin herramientas en marcha y sin hacer nada durante `quiet_minutes` (system.toml, 5 por defecto) |
| Crashed | el registro dice que sigue en marcha, pero el proceso ya no existe (se comprueba por PID y hora de inicio) |
| Interrupted | cortada por un límite de uso, el máximo de turnos, un error durante la ejecución o el timeout |
| Finished without confirming | la respuesta no trae la línea `STATUS:` (una ejecución cortada por un límite nunca la escribe) |
| Blocked / Needs confirmation | el sistema terminó con `STATUS: BLOCKED` o `STATUS: NEEDS_CONFIRMATION` |
| Done / Verified / Verification failed | `STATUS: DONE`, y después el `verify_command` del sistema, sin modelo |
| Done · no verification configured | la comprobación se ejecutó pero no había nada que verificar (CASE: todos los repos SKIP) |
| Done · verification not run | la comprobación no pudo ejecutarse tal como está configurada (`verify_error_codes`; CASE: proyecto o tarea inexistente) |

`STATUS: DONE` significa que la orden terminó. Nunca cambia el estado de una tarea del proyecto: las tareas de CASE
solo cambian en CASE, y solo el usuario las marca como hechas. La vista de proyectos muestra el estado de la tarea
según CASE y, junto a la tarea en curso, cómo fue su última orden (`delegate.py --task-id BIL-013` liga una orden a
una tarea).

El `CLAUDE.md` de cada sistema le pide terminar con `STATUS: DONE | BLOCKED | NEEDS_CONFIRMATION — <motivo>`.
`delegate.py` lee el JSON completo de `claude -p` (`is_error`, `subtype`) y el stderr, guarda en el registro de
tareas el PID, el id de sesión y el resultado, y lanza `verify_command` tras un DONE. Cuando una tarea pasa a ámbar
o rojo, el HUD lo avisa y lo dice en voz alta salvo que la voz esté silenciada.

Dos avisos de Claude Code tienen su propio motivo, con la solución, en vez de un fallo sin explicación: una carpeta de
proyecto en la que aún no se ha aceptado la confianza (se ignoran sus directorios adicionales, así que la orden queda
sin confirmar: abre `claude` allí una vez y acepta) y un inicio de sesión a punto de caducar o caducado (ejecuta
`claude setup-token` para trabajos desatendidos).

```toml
# system.toml
verify_command = 'node --test "workspace/portfolio/tests/*.test.mjs"'   # o una lista con {system_dir}, {project}, {task}
verify_timeout = 300
verify_error_codes = []           # códigos de salida que significan "no se pudo ejecutar así", no "falla"
quiet_minutes = 5
```

Tests (sin red ni modelo): `python -m unittest discover -s tests`. Con `CASE_DIR` apuntando a una copia de CASE,
también se prueban sus comandos reales `status` y `workspace` sobre un mundo inventado.

## Sistemas con proyectos

Algunos sistemas tienen varios proyectos que no deben mezclarse, cada uno con sus repositorios, su proveedor de
git y sus reglas. [CASE](systems/case/system.toml) es el primero. Un sistema lo activa en su `system.toml`:

```toml
system_dir = ""                  # vive en su propio repositorio: su carpeta va en config.local.toml
workspace_command = ["python", "{system_dir}/scripts/case.py", "workspace", "--project", "{project}"]  # dónde corre cada tarea
requires_project = true           # delegate.py rechaza las tareas sin --project <slug>
project_env = "CASE_PROJECT"      # el slug también llega a la sesión aquí, para el hook del propio sistema
plugin = "case"                   # sus skills llegan como skills de plugin (case:developer): se quita el prefijo
plugin_dir = "{system_dir}/plugin"   # opcional: claude -p --plugin-dir, por si falla la instalación del usuario
status_command = ["python", "{system_dir}/scripts/case.py", "status", "--json"]   # solo lectura, sin modelo
status_sample = "../../server/sample/case_status.json"                              # mientras no está instalado
```

```toml
# config.local.toml (ignorado por git, se aplica sobre config.toml)
[systems.case]
system_dir = "/ruta/a/CASE"
```

- **Pastilla de proyecto.** La cabecera muestra siempre el proyecto activo (`◆ CASE · billing-api ▾`) con su
  vault, su proveedor de git y sus reglas. Se cambia desde la pastilla o desde Ctrl K. El HUD lo añade a cada
  mensaje para TARS, y TARS lo pasa como `--project`; si nombras otro proyecto, pregunta antes.
- **Vista de proyectos.** Pulsa la tarjeta del sistema (o Ctrl K; Esc la cierra): proyectos por vault, la tarea en
  curso, las órdenes que TARS mandó a ese proyecto con su estado, las tareas por estado, repositorios y pull
  requests, los agentes (skills) trabajando en directo, y el diario y el research recientes. Es de solo lectura: un
  botón pone la orden en el campo de texto y la envías tú.
- **Skills como agentes.** El flujo en directo enciende los agentes de un sistema tanto si son subagentes (la
  herramienta `Agent`) como skills (la herramienta `Skill`, o una tarea que empieza por `/<skill>`). Un skill cuenta
  como activo hasta que empieza otro o termina el turno. Los subagentes que comparten un tipo genérico (CASE lanza
  code-reviewer y refuter como general-purpose) se identifican con `match_description` en `system.toml`, un texto
  que contiene su descripción; siguen encendidos hasta que vuelve su resultado, y entonces se enciende otra vez el
  skill anterior.
- El comando de estado se ejecuta cada 60 s (cada 10 s con la vista abierta). Al navegador solo llega una lista fija
  de campos, así que nunca llegan rutas locales. Solo se usan datos reales si el comando termina con código 0 y un
  estado válido según `server/schemas/case_status.schema.json` (copia del esquema de CASE); si no, el HUD muestra
  datos de ejemplo ficticios marcados como **SAMPLE**, con el motivo, y a TARS se le indica que no delegue en él.
- **Dónde corren las tareas.** Cada tarea de CASE corre en la carpeta de su proyecto (`workspace_command`), que
  tiene los ajustes del proyecto, el hook de aislamiento de CASE y sus repositorios; el proyecto llega a la sesión
  solo como `CASE_PROJECT`. Esa carpeta es una ruta local: el registro la guarda para el servidor del HUD, que nunca
  la envía al navegador.

## Seguridad

- El servidor solo escucha en 127.0.0.1 y rechaza peticiones de otros orígenes, así que otras webs no pueden
  manejar TARS.
- TARS solo escribe en `orchestrator/`. Cada sistema tiene su propio hook: el asistente personal solo escribe
  borradores y nunca envía correo, y los agentes de código solo escriben en su proyecto. No hacen push a `main` o
  `master`, ni push forzado, ni fusionan.
- Las herramientas no preautorizadas necesitan tu permiso desde el HUD.
- El HUD nunca llama al modelo por su cuenta. Los paneles se refrescan leyendo ficheros.

Los hooks son barandillas, no un entorno aislado. Revisa lo que permites en cada `settings.json`, sobre todo si
apuntas los agentes de código a repositorios reales.

## Configuración

Todo está en `config.toml`: puerto, modelos (Sonnet por defecto; los subagentes eligen el suyo, y los ligeros usan
Haiku), carpeta de sistemas, tiempo máximo por encargo, ruta de la CLI de Claude Code e idioma de la voz.

## Créditos

- Componentes de [Liquid Glass UI](https://github.com/bilalgursen/liquid-glass), copiados sin cambios en
  `frontend/src/components/liquid-glass/`. MIT, © 2026 Bilal Abdullah Gürşen (ver el `LICENSE` de esa carpeta).
- [UI SDK](https://github.com/vercel-labs/ui) de Vercel Labs, la base sobre la que se construyen esos componentes.
- [React](https://react.dev), [Vite](https://vite.dev) y [Tailwind CSS](https://tailwindcss.com).
- Iconos [Iconoir](https://iconoir.com) (MIT).
- Fuentes [Inter](https://rsms.me/inter/) y [Space Grotesk](https://github.com/floriankarsten/space-grotesk) (SIL
  Open Font License), incluidas mediante Fontsource.
- Backend con [FastAPI](https://fastapi.tiangolo.com) y [Uvicorn](https://www.uvicorn.org).
- Hecho con el [Claude Agent SDK](https://docs.claude.com/en/docs/agent-sdk/overview) y Claude Code.

Vídeo de presentación:

- [Higgsfield](https://higgsfield.ai): planos cinematográficos del núcleo generados con IA.
- [Playwright](https://playwright.dev): grabación de los planos de la interfaz.
- [FFmpeg](https://ffmpeg.org): montaje, etalonado y transiciones.
- Música original generada con código.

El diseño es original. "TARS" es solo el nombre del asistente; el proyecto no tiene relación con ninguna película
ni estudio.

## Licencia

[MIT](LICENSE)
