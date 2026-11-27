# Assist

Assist is a local AI-assisted workspace for managing projects from one dark developer-console UI. It discovers project folders, starts and stops them as managed processes, tracks run status, keeps logs, and provides an assistant panel for deployment and coding help.

## What it does

- Scans Pinokio `api` and `plugin` folders for projects (Node, Python, Go, Rust, Docker, and Pinokio launchers).
- Lets you add any folder as a project and override its start command.
- Starts, stops, and restarts projects while capturing stdout/stderr.
- Detects URLs printed by servers and links to them.
- Shows run history, status, duration, exit codes, and log tails.
- Includes an assistant that can run simple commands (`start <project>`, `status`, `logs <project>`) and can optionally call an OpenAI-compatible AI endpoint for fuller answers.

## Use it

1. Install: click **Install** in Pinokio.
2. Start: click **Start** in Pinokio.
3. Open the web UI from the Pinokio menu.
4. Click **Scan projects** or **Add project**.
5. Use the Projects, Runs & Logs, and Assistant tabs.

The server binds to `127.0.0.1` only. It can execute the start commands you configure, so keep it local.

## Configuration

Open **Settings** in the UI to configure:

- AI provider: OpenAI-compatible base URL, model, optional API key, and enable toggle.
- Project roots: one folder per line. Leave blank to scan Pinokio `api` and `plugin` automatically.

Default AI endpoint is Ollama's OpenAI-compatible API at `http://127.0.0.1:11434/v1`.

## API

Base URL is the local URL shown by Pinokio, for example `http://127.0.0.1:42003`. All endpoints are JSON.

### Health

```bash
curl http://127.0.0.1:42003/api/health
```

### Overview

```bash
curl http://127.0.0.1:42003/api/overview
```

```js
const overview = await fetch("http://127.0.0.1:42003/api/overview").then(r => r.json());
```

```python
import requests
overview = requests.get("http://127.0.0.1:42003/api/overview").json()
```

### Projects

```bash
curl http://127.0.0.1:42003/api/projects
curl -X POST http://127.0.0.1:42003/api/projects/scan
curl -X POST http://127.0.0.1:42003/api/projects \
  -H "content-type: application/json" \
  -d '{"path":"F:\\path\\to\\project","startCommand":"npm run dev"}'
curl -X PATCH http://127.0.0.1:42003/api/projects/<id> \
  -H "content-type: application/json" \
  -d '{"startCommand":"npm run dev"}'
```

```js
await fetch("http://127.0.0.1:42003/api/projects", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ path: "F:\\path\\to\\project" })
});
```

```python
requests.post(
    "http://127.0.0.1:42003/api/projects",
    json={"path": "F:\\path\\to\\project"},
)
```

### Start / stop / restart

```bash
curl -X POST http://127.0.0.1:42003/api/projects/<id>/start
curl -X POST http://127.0.0.1:42003/api/projects/<id>/stop
curl -X POST http://127.0.0.1:42003/api/projects/<id>/restart
```

### Runs and logs

```bash
curl "http://127.0.0.1:42003/api/runs?limit=50"
curl "http://127.0.0.1:42003/api/runs/<run_id>/logs?lines=200"
curl -X POST "http://127.0.0.1:42003/api/runs/<run_id>/stop"
```

### Assistant

```bash
curl -X POST http://127.0.0.1:42003/api/chat \
  -H "content-type: application/json" \
  -d '{"message":"status","history":[]}'
```

The assistant accepts simple commands such as `start <project>`, `stop <project>`, `restart <project>`, `status`, `logs <project>`, `projects`, and `help`. Other questions are sent to the configured AI provider when enabled.

### Settings and filesystem helpers

```bash
curl http://127.0.0.1:42003/api/settings
curl -X PUT http://127.0.0.1:42003/api/settings \
  -H "content-type: application/json" \
  -d '{"ai":{"enabled":true,"baseUrl":"http://127.0.0.1:11434/v1","model":"llama3.1"}}'
curl "http://127.0.0.1:42003/api/fs/list?path=F:\\"
curl -X POST http://127.0.0.1:42003/api/fs/open \
  -H "content-type: application/json" \
  -d '{"path":"F:\\path\\to\\project"}'
```

## Files

- `app/server.js` — HTTP server and process manager.
- `app/public/` — browser UI.
- `data/` — local projects, settings, run history, and logs (gitignored).
- `install.js`, `start.js`, `update.js`, `reset.js`, `pinokio.js` — Pinokio launcher scripts.
