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
`test_command` cómo se lanzan sus tests. Si está fuera de la carpeta de TARS, añádelo a `additionalDirectories` en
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
