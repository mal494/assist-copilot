const http = require("http");
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { spawn } = require("child_process");

const APP_DIR = __dirname;
const ROOT_DIR = path.resolve(process.env.ASSIST_ROOT || path.join(APP_DIR, ".."));
const PUBLIC_DIR = path.join(APP_DIR, "public");
const DATA_DIR = path.join(ROOT_DIR, "data");
const LOG_DIR = path.join(DATA_DIR, "logs");
const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");
const PROJECTS_FILE = path.join(DATA_DIR, "projects.json");
const RUNS_FILE = path.join(DATA_DIR, "runs.json");

const fspRead = (file) => fsp.readFile(file, "utf8");
const pathExists = async (p) => {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
};
const readJson = async (file, fallback) => {
  try {
    return JSON.parse(await fspRead(file));
  } catch {
    return fallback;
  }
};
const writeJson = async (file, data) => {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(data, null, 2));
};
const samePath = (a, b) => {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === "win32" ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
};
const stableId = (p) => {
  const normalized = process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p);
  return crypto.createHash("sha1").update(normalized).digest("hex").slice(0, 12);
};
const nowIso = () => new Date().toISOString();

let pinokioHome = null;
let pinokioConfig = null;
let settings = null;
let projects = [];
let runs = new Map();
let saveRunsTimer = null;
let startedAt = Date.now();

const DEFAULT_SETTINGS = {
  roots: [],
  ai: {
    enabled: true,
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "llama3.1",
    apiKey: ""
  }
};

async function readPinokioConfig() {
  try {
    return JSON.parse(await fspRead(path.join(os.homedir(), ".pinokio", "config.json")));
  } catch {
    return null;
  }
}

async function resolvePinokioHome() {
  if (process.env.PINOKIO_HOME) return path.resolve(process.env.PINOKIO_HOME);
  pinokioConfig = await readPinokioConfig();
  if (pinokioConfig && pinokioConfig.home) return path.resolve(pinokioConfig.home);

  const candidates = ["http://127.0.0.1:42000/pinokio/home"];
  if (pinokioConfig && pinokioConfig.access) {
    const { protocol = "http", host, port } = pinokioConfig.access;
    if (host && port) candidates.push(`${protocol}://${host}:${port}/pinokio/home`);
  }
  for (const url of candidates) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
      const data = await res.json();
      if (data && data.path) return path.resolve(data.path);
    } catch {}
  }
  return null;
}

function defaultRoots() {
  if (!pinokioHome) return [];
  return [path.join(pinokioHome, "api"), path.join(pinokioHome, "plugin")];
}
function effectiveRoots() {
  const configured = Array.isArray(settings.roots) ? settings.roots.filter(Boolean) : [];
  if (configured.length) return configured.map((p) => path.resolve(p));
  return defaultRoots();
}

async function detectProject(dir) {
  const abs = path.resolve(dir);
  if (!(await pathExists(abs))) return null;
  const stat = await fsp.stat(abs).catch(() => null);
  if (!stat || !stat.isDirectory()) return null;

  const baseName = path.basename(abs);
  const packageJsonPath = path.join(abs, "package.json");
  const pinokioJsonPath = path.join(abs, "pinokio.json");
  const pinokioJsPath = path.join(abs, "pinokio.js");
  const requirementsPath = path.join(abs, "requirements.txt");
  const pyprojectPath = path.join(abs, "pyproject.toml");
  const pipfilePath = path.join(abs, "Pipfile");
  const cargoPath = path.join(abs, "Cargo.toml");
  const goModPath = path.join(abs, "go.mod");
  const dockerComposePath = path.join(abs, "docker-compose.yml");
  const composePath = path.join(abs, "compose.yml");

  const [hasPackage, hasPinokioJson, hasPinokioJs, hasRequirements, hasPyproject, hasPipfile, hasCargo, hasGoMod, hasDockerCompose, hasCompose] = await Promise.all([
    pathExists(packageJsonPath),
    pathExists(pinokioJsonPath),
    pathExists(pinokioJsPath),
    pathExists(requirementsPath),
    pathExists(pyprojectPath),
    pathExists(pipfilePath),
    pathExists(cargoPath),
    pathExists(goModPath),
    pathExists(dockerComposePath),
    pathExists(composePath)
  ]);

  let pkg = null;
  let pinokioJson = null;
  if (hasPackage) pkg = await readJson(packageJsonPath, null);
  if (hasPinokioJson) pinokioJson = await readJson(pinokioJsonPath, null);

  let type = "custom";
  let detectedStartCommand = "";
  const notes = [];

  if (hasPackage && pkg) {
    type = "node";
    const scripts = pkg.scripts || {};
    const preferred = ["dev", "start", "serve", "preview", "launch", "run"];
    for (const name of preferred) {
      if (scripts[name]) {
        detectedStartCommand = `npm run ${name}`;
        break;
      }
    }
    if (!detectedStartCommand && pkg.main && (await pathExists(path.join(abs, pkg.main)))) {
      detectedStartCommand = `node ${pkg.main}`;
    }
    if (!detectedStartCommand && (await pathExists(path.join(abs, "index.js")))) {
      detectedStartCommand = "node index.js";
    }
  } else if (hasRequirements || hasPyproject || hasPipfile) {
    type = "python";
    const entries = ["app.py", "main.py", "server.py", "webui.py", "run.py", "manage.py"];
    for (const entry of entries) {
      if (await pathExists(path.join(abs, entry))) {
        detectedStartCommand = `python ${entry}`;
        break;
      }
    }
    if (!detectedStartCommand) notes.push("Python project detected, but no common entry file was found.");
  } else if (hasCargo) {
    type = "rust";
    detectedStartCommand = "cargo run";
  } else if (hasGoMod) {
    type = "go";
    detectedStartCommand = "go run .";
  } else if (hasDockerCompose || hasCompose) {
    type = "docker";
    detectedStartCommand = "docker compose up";
    notes.push("Docker detected. Pinokio prefers native installs when possible.");
  } else if (hasPinokioJs || hasPinokioJson) {
    type = "pinokio";
    notes.push("Pinokio launcher detected. Set a custom command if you want Assist to run it directly.");
  } else {
    const pythonEntries = ["app.py", "main.py", "server.py", "webui.py", "run.py"];
    for (const entry of pythonEntries) {
      if (await pathExists(path.join(abs, entry))) {
        type = "python";
        detectedStartCommand = `python ${entry}`;
        break;
      }
    }
    if (type === "custom" && !(await pathExists(path.join(abs, "index.js")))) return null;
    if (type === "custom" && (await pathExists(path.join(abs, "index.js")))) {
      type = "node";
      detectedStartCommand = "node index.js";
    }
  }

  if ((hasPinokioJs || hasPinokioJson) && type !== "pinokio") {
    notes.push("Pinokio launcher files detected.");
  }

  const name = (pinokioJson && pinokioJson.title) || (pkg && pkg.name) || baseName;
  const description = (pinokioJson && pinokioJson.description) || (pkg && pkg.description) || "";
  return {
    id: stableId(abs),
    name,
    path: abs,
    type,
    description,
    notes,
    startCommand: "",
    stopCommand: "",
    urlPattern: "",
    detectedStartCommand,
    createdAt: nowIso(),
    updatedAt: nowIso()
  };
}

async function scanRoots() {
  const roots = effectiveRoots();
  const found = [];
  for (const root of roots) {
    let entries = [];
    try {
      entries = await fsp.readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const project = await detectProject(path.join(root, entry.name));
      if (project) found.push(project);
    }
  }
  return { roots, found };
}

async function upsertProject(detected) {
  const existing = projects.find((p) => samePath(p.path, detected.path));
  if (existing) {
    const preserved = {
      startCommand: existing.startCommand || "",
      stopCommand: existing.stopCommand || "",
      urlPattern: existing.urlPattern || "",
      notes: existing.notes && existing.notes.length ? existing.notes : detected.notes,
      createdAt: existing.createdAt || detected.createdAt
    };
    Object.assign(existing, detected, preserved, { id: existing.id || detected.id, updatedAt: nowIso() });
    return existing;
  }
  projects.push(detected);
  return detected;
}

async function saveProjects() {
  await writeJson(PROJECTS_FILE, projects);
}

function effectiveCommand(project) {
  return (project.startCommand || project.detectedStartCommand || "").trim();
}

function activeRunForProject(projectId) {
  return Array.from(runs.values()).find((run) => run.projectId === projectId && (run.status === "running" || run.status === "stopping")) || null;
}
function lastRunForProject(projectId) {
  return Array.from(runs.values())
    .filter((run) => run.projectId === projectId)
    .sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt))[0] || null;
}

function projectView(project) {
  const active = activeRunForProject(project.id);
  const last = lastRunForProject(project.id);
  const run = active || last;
  return {
    ...project,
    command: effectiveCommand(project),
    status: active ? active.status : last ? last.status : "idle",
    activeRun: active ? serializeRun(active) : null,
    lastRun: last ? serializeRun(last) : null,
    url: run && run.url ? run.url : ""
  };
}
function projectsView() {
  return projects.map(projectView).sort((a, b) => a.name.localeCompare(b.name));
}

function serializeRun(run) {
  const { tail, logStream, killTimer, child, ...rest } = run;
  return { ...rest };
}
function runsView(limit = 100) {
  return Array.from(runs.values())
    .sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt))
    .slice(0, limit)
    .map(serializeRun);
}

async function scheduleSaveRuns() {
  if (saveRunsTimer) return;
  saveRunsTimer = setTimeout(async () => {
    saveRunsTimer = null;
    try {
      await writeJson(RUNS_FILE, runsView(200));
    } catch (err) {
      console.error("Failed to save runs:", err);
    }
  }, 500);
  if (saveRunsTimer.unref) saveRunsTimer.unref();
}

async function appendLog(run, chunk) {
  const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
  if (!text) return;
  if (run.logStream) run.logStream.write(text);
  run.tail = (run.tail + text).slice(-200000);
  if (!run.url) {
    const match = text.match(/https?:\/\/[^\s)"']+|(?:localhost|127\.0\.0\.1):\d{2,5}/);
    if (match) run.url = match[0];
  }
  await scheduleSaveRuns();
}

async function loadRuns() {
  const data = await readJson(RUNS_FILE, []);
  if (!Array.isArray(data)) return;
  for (const run of data) {
    if (!run || !run.id) continue;
    const restored = { ...run, tail: "", logStream: null, killTimer: null };
    if (restored.status === "running" || restored.status === "stopping") {
      restored.status = "interrupted";
      restored.endedAt = restored.endedAt || nowIso();
      restored.exitCode = restored.exitCode ?? null;
    }
    runs.set(restored.id, restored);
  }
}

function startRun(project, commandOverride) {
  const active = activeRunForProject(project.id);
  if (active) {
    const err = new Error(`Project "${project.name}" is already running.`);
    err.statusCode = 409;
    throw err;
  }
  const command = (commandOverride || effectiveCommand(project) || "").trim();
  if (!command) {
    const err = new Error(`No start command for "${project.name}". Set a start command first.`);
    err.statusCode = 400;
    throw err;
  }

  const id = crypto.randomUUID();
  const logFile = path.join(LOG_DIR, `${id}.log`);
  const logStream = fs.createWriteStream(logFile, { flags: "a" });
  const run = {
    id,
    projectId: project.id,
    projectName: project.name,
    projectPath: project.path,
    command,
    cwd: project.path,
    pid: null,
    status: "running",
    startedAt: nowIso(),
    endedAt: null,
    exitCode: null,
    signal: null,
    url: "",
    logFile,
    tail: "",
    logStream,
    killTimer: null,
    child: null,
    stopRequested: false
  };

  runs.set(id, run);
  const child = spawn(command, [], {
    cwd: project.path,
    shell: true,
    env: {
      ...process.env,
      ASSIST_PROJECT_PATH: project.path,
      ASSIST_PROJECT_NAME: project.name
    },
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"]
  });
  run.pid = child.pid || null;
  run.child = child;

  child.stdout.on("data", (chunk) => appendLog(run, chunk));
  child.stderr.on("data", (chunk) => appendLog(run, chunk));
  child.on("error", async (err) => {
    await appendLog(run, `\n[assist] failed to start process: ${err.message}\n`);
    run.status = "failed";
    run.endedAt = nowIso();
    run.exitCode = null;
    run.signal = null;
    if (run.logStream) run.logStream.end();
    await scheduleSaveRuns();
  });
  child.on("close", async (code, signal) => {
    run.status = run.stopRequested ? "stopped" : code === 0 ? "success" : "failed";
    run.endedAt = nowIso();
    run.exitCode = code;
    run.signal = signal || null;
    if (run.logStream) run.logStream.end();
    await scheduleSaveRuns();
  });

  appendLog(run, `$ ${command}\n[cwd] ${project.path}\n[pid] ${run.pid || "unknown"}\n\n`);
  scheduleSaveRuns();
  return run;
}

function isPidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

function stopRun(run) {
  if (!run || (run.status !== "running" && run.status !== "stopping")) return false;
  run.stopRequested = true;
  run.status = "stopping";
  const pid = run.pid;
  if (!pid) {
    run.status = "stopped";
    run.endedAt = nowIso();
    scheduleSaveRuns();
    return true;
  }
  if (process.platform === "win32") {
    try {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } catch {}
  } else {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
    }
    run.killTimer = setTimeout(() => {
      if (run.status === "running" || run.status === "stopping") {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          try {
            process.kill(pid, "SIGKILL");
          } catch {}
        }
      }
    }, 5000);
    if (run.killTimer.unref) run.killTimer.unref();
  }
  if (!run.child) {
    run.killTimer = setTimeout(() => {
      if (run.status === "running" || run.status === "stopping") {
        run.status = "stopped";
        run.endedAt = run.endedAt || nowIso();
        scheduleSaveRuns();
      }
    }, 4000);
    if (run.killTimer.unref) run.killTimer.unref();
  }
  appendLog(run, `\n[assist] stop requested for pid ${pid}\n`);
  scheduleSaveRuns();
  return true;
}

async function tailFile(file, maxBytes = 512 * 1024) {
  try {
    const stat = await fsp.stat(file);
    const size = stat.size;
    const start = Math.max(0, size - maxBytes);
    const handle = await fsp.open(file, "r");
    try {
      const length = size - start;
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, start);
      return buffer.toString("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return "";
  }
}
function tailText(text, lines = 120) {
  const arr = String(text || "").split(/\r?\n/);
  return arr.slice(-lines).join("\n");
}

function findProject(query) {
  if (!query) return null;
  const q = String(query).trim().toLowerCase();
  if (!q) return null;
  return projectsView().find((p) => {
    return p.id === q || p.name.toLowerCase() === q || p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q);
  }) || null;
}

async function projectLogs(project, lines = 80) {
  const run = activeRunForProject(project.id) || lastRunForProject(project.id);
  if (!run) return "No runs yet for this project.";
  const text = await tailFile(run.logFile, 256 * 1024);
  return tailText(text, lines) || "Log is empty.";
}

function localAssistantReply(message, context) {
  const text = String(message || "").toLowerCase();
  const project = context.selectedProject;
  const running = context.projects.filter((p) => p.status === "running" || p.status === "stopping");
  const failed = context.recentRuns.filter((r) => r.status === "failed").slice(0, 5);

  if (text.includes("deploy") || text.includes("deployment")) {
    const name = project ? project.name : "the selected project";
    return [
      `Deployment checklist for ${name}:`,
      "1. Confirm the project has a start command and required env vars.",
      "2. Run install/setup steps before starting the service.",
      "3. Start the project and watch the first logs for errors.",
      "4. Verify the detected URL or health endpoint responds.",
      "5. Keep the latest logs handy; if it fails, share the error and I will help diagnose it."
    ].join("\n");
  }
  if (text.includes("code") || text.includes("coding") || text.includes("debug")) {
    return [
      "I can help with coding workflows once you point me at a project.",
      "Try commands like: `status`, `logs <project>`, `start <project>`, or ask me to explain a failure from the latest logs.",
      project ? `Selected project: ${project.name} (${project.path})` : "No project is selected yet."
    ].join("\n");
  }
  if (text.includes("start") || text.includes("run")) {
    if (!context.projects.length) return "No projects discovered yet. Scan projects or add a folder first.";
    const lines = context.projects.slice(0, 12).map((p) => `- ${p.name}: ${p.status}${p.command ? ` (${p.command})` : " (no command)"}`);
    return ["Projects:", ...lines, "", "Say `start <project name>` to launch one."].join("\n");
  }
  if (text.includes("status") || text.includes("health")) {
    return [
      `Running: ${running.length}`,
      `Projects: ${context.projects.length}`,
      `Recent failed runs: ${failed.length}`,
      running.length ? `Active: ${running.map((p) => p.name).join(", ")}` : "Nothing is currently running."
    ].join("\n");
  }
  if (failed.length) {
    return `Latest failed run: ${failed[0].projectName} — ${failed[0].command}. Open Logs to inspect the error.`;
  }
  return [
    "Assist is ready.",
    "I can start/stop projects, show status and logs, and help with deployment or coding questions.",
    "Examples: `start web`, `status`, `logs api`, `help`.",
    context.ai.configured ? "" : "AI provider is not configured, so I am using local assist mode. Add an OpenAI-compatible endpoint in Settings for fuller answers."
  ].filter(Boolean).join("\n");
}

async function tryLocalAssistantAction(message) {
  const text = String(message || "").trim();
  if (!text) return null;
  const lower = text.toLowerCase();

  let match = lower.match(/^(start|run|launch)\s+(.+)$/i);
  if (match) {
    const project = findProject(match[2]);
    if (!project) return { handled: true, reply: `I could not find a project matching "${match[2]}". Try \`projects\` to list them.` };
    try {
      const run = startRun(project);
      return { handled: true, reply: `Started ${project.name}: ${run.command}`, action: { type: "start", projectId: project.id, runId: run.id } };
    } catch (err) {
      return { handled: true, reply: err.message };
    }
  }

  match = lower.match(/^(stop|kill|terminate)\s+(.+)$/i);
  if (match) {
    const project = findProject(match[2]);
    if (!project) return { handled: true, reply: `I could not find a project matching "${match[2]}".` };
    const run = activeRunForProject(project.id);
    if (!run) return { handled: true, reply: `${project.name} is not running.` };
    stopRun(run);
    return { handled: true, reply: `Stop requested for ${project.name}.`, action: { type: "stop", projectId: project.id, runId: run.id } };
  }

  match = lower.match(/^(restart|reload)\s+(.+)$/i);
  if (match) {
    const project = findProject(match[2]);
    if (!project) return { handled: true, reply: `I could not find a project matching "${match[2]}".` };
    const active = activeRunForProject(project.id);
    if (active) stopRun(active);
    setTimeout(() => {
      try {
        startRun(project);
      } catch {}
    }, 900);
    return { handled: true, reply: `Restarting ${project.name}.`, action: { type: "restart", projectId: project.id } };
  }

  match = lower.match(/^logs?\s*(.*)$/i);
  if (match && match[1]) {
    const project = findProject(match[1]);
    if (!project) return { handled: true, reply: `I could not find a project matching "${match[1]}".` };
    const logs = await projectLogs(project, 80);
    return { handled: true, reply: `Recent logs for ${project.name}:\n\`\`\`\n${logs}\n\`\`\`` };
  }

  if (/^(projects?|list|help|status|state|health)\b/.test(lower)) {
    const context = await buildAssistantContext({});
    if (lower.startsWith("projects") || lower.startsWith("list")) {
      const lines = context.projects.slice(0, 20).map((p) => `- ${p.name}: ${p.status}${p.command ? ` — ${p.command}` : ""}`);
      return { handled: true, reply: lines.length ? ["Projects:", ...lines].join("\n") : "No projects discovered yet." };
    }
    if (lower.startsWith("help")) {
      return { handled: true, reply: "Commands: `start <project>`, `stop <project>`, `restart <project>`, `status`, `logs <project>`, `projects`, `help`. You can also ask deployment or coding questions." };
    }
    const running = context.projects.filter((p) => p.status === "running" || p.status === "stopping");
    return { handled: true, reply: [`Running: ${running.length}`, `Projects: ${context.projects.length}`, `Recent runs: ${context.recentRuns.length}`, running.length ? `Active: ${running.map((p) => p.name).join(", ")}` : "Nothing is currently running."].join("\n") };
  }

  return null;
}

async function buildAssistantContext(body = {}) {
  const project = body.projectId ? projectsView().find((p) => p.id === body.projectId) || null : null;
  let logTail = "";
  if (body.runId) {
    const run = runs.get(body.runId);
    if (run) logTail = tailText(await tailFile(run.logFile, 128 * 1024), 80);
  } else if (project) {
    const run = activeRunForProject(project.id) || lastRunForProject(project.id);
    if (run) logTail = tailText(await tailFile(run.logFile, 128 * 1024), 60);
  }
  return {
    pinokioHome,
    roots: effectiveRoots(),
    selectedProject: project,
    projects: projectsView().map((p) => ({ id: p.id, name: p.name, path: p.path, type: p.type, status: p.status, command: p.command, url: p.url })),
    recentRuns: runsView(12),
    logTail,
    ai: {
      configured: Boolean(settings.ai && settings.ai.enabled && settings.ai.baseUrl && settings.ai.model),
      baseUrl: settings.ai ? settings.ai.baseUrl : "",
      model: settings.ai ? settings.ai.model : ""
    }
  };
}

async function callAI(message, context, history = []) {
  const ai = settings.ai || {};
  if (!ai.enabled || !ai.baseUrl || !ai.model) return null;
  const baseUrl = String(ai.baseUrl).trim().replace(/\/+$/, "");
  const endpoint = baseUrl.endsWith("/chat/completions") ? baseUrl : `${baseUrl}/chat/completions`;
  const system = [
    "You are Assist, a local AI project copilot inside Pinokio.",
    "Help the user start projects, understand deployment status, inspect logs, and plan coding work.",
    "Be concise and practical. If the user asks you to run something, tell them the exact command to say, for example `start <project>`.",
    "Use the provided context for project names, paths, statuses, and logs. Do not invent project details."
  ].join(" ");
  const payload = {
    model: ai.model,
    temperature: 0.2,
    messages: [
      { role: "system", content: system },
      { role: "system", content: `Context JSON:\n${JSON.stringify(context, null, 2)}` },
      ...(Array.isArray(history) ? history.slice(-12) : []),
      { role: "user", content: String(message || "") }
    ]
  };
  const headers = { "content-type": "application/json" };
  if (ai.apiKey) headers.authorization = `Bearer ${ai.apiKey}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`AI request failed (${res.status}): ${text.slice(0, 500)}`);
    const data = JSON.parse(text);
    return data?.choices?.[0]?.message?.content || "";
  } finally {
    clearTimeout(timer);
  }
}

async function handleChat(body) {
  const message = String(body.message || "").trim();
  if (!message) {
    const err = new Error("message is required");
    err.statusCode = 400;
    throw err;
  }
  const local = await tryLocalAssistantAction(message);
  if (local) return { ok: true, ...local };

  const context = await buildAssistantContext(body);
  let reply = "";
  let provider = "local";
  try {
    reply = await callAI(message, context, body.history || []);
    if (reply) provider = "ai";
  } catch (err) {
    reply = `AI provider error: ${err.message}\n\n` + localAssistantReply(message, context);
    provider = "local-fallback";
  }
  if (!reply) reply = localAssistantReply(message, context);
  return { ok: true, reply, provider, action: null };
}

function publicSettings() {
  const ai = { ...(settings.ai || {}) };
  const apiKey = ai.apiKey || "";
  delete ai.apiKey;
  ai.apiKeySet = Boolean(apiKey);
  return { roots: settings.roots || [], effectiveRoots: effectiveRoots(), ai };
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error("Request body too large");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { raw };
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  res.end(body);
}
function sendError(res, err) {
  const status = err.statusCode || 500;
  sendJson(res, status, { ok: false, error: err.message || String(err) });
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2"
};

async function serveStatic(req, res, pathname) {
  let rel = pathname === "/" ? "/index.html" : pathname;
  let filePath;
  try {
    filePath = path.normalize(path.join(PUBLIC_DIR, decodeURIComponent(rel)));
  } catch {
    return sendError(res, Object.assign(new Error("Bad path"), { statusCode: 400 }));
  }
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
    return sendError(res, Object.assign(new Error("Forbidden"), { statusCode: 403 }));
  }
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) throw new Error("Not a file");
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream", "cache-control": "no-store" });
    fs.createReadStream(filePath).pipe(res);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

async function listDirectories(targetPath) {
  const dir = targetPath ? path.resolve(targetPath) : os.homedir();
  const stat = await fsp.stat(dir).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    const err = new Error("Directory not found");
    err.statusCode = 404;
    throw err;
  }
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  const dirs = entries
    .filter((e) => e.isDirectory())
    .filter((e) => !e.name.startsWith(".") && !["node_modules", "dist", "build", "out", "target"].includes(e.name))
    .map((e) => ({ name: e.name, path: path.join(dir, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 500);
  const parent = path.dirname(dir);
  return { path: dir, parent: parent === dir ? null : parent, dirs };
}

async function openPath(targetPath) {
  const target = path.resolve(targetPath || "");
  if (!(await pathExists(target))) {
    const err = new Error("Path not found");
    err.statusCode = 404;
    throw err;
  }
  const cmd = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  try {
    const child = spawn(cmd, [target], { detached: true, stdio: "ignore", windowsHide: true });
    child.unref();
  } catch (err) {
    const e = new Error(`Could not open path: ${err.message}`);
    e.statusCode = 500;
    throw e;
  }
  return { ok: true };
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const method = req.method || "GET";

  if (pathname === "/api/health" && method === "GET") {
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === "/api/overview" && method === "GET") {
    const view = projectsView();
    const running = view.filter((p) => p.status === "running" || p.status === "stopping");
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    const failed24h = runsView(500).filter((r) => r.status === "failed" && new Date(r.endedAt || r.startedAt).getTime() > dayAgo).length;
    return sendJson(res, 200, {
      ok: true,
      pinokioHome,
      uptime: Math.floor((Date.now() - startedAt) / 1000),
      stats: { projects: view.length, running: running.length, failed24h, runs: runs.size },
      ai: {
        enabled: Boolean(settings.ai && settings.ai.enabled),
        configured: Boolean(settings.ai && settings.ai.enabled && settings.ai.baseUrl && settings.ai.model),
        baseUrl: settings.ai ? settings.ai.baseUrl : "",
        model: settings.ai ? settings.ai.model : "",
        apiKeySet: Boolean(settings.ai && settings.ai.apiKey)
      }
    });
  }

  if (pathname === "/api/projects" && method === "GET") {
    return sendJson(res, 200, { ok: true, projects: projectsView() });
  }

  if (pathname === "/api/projects/scan" && method === "POST") {
    const { roots, found } = await scanRoots();
    for (const project of found) await upsertProject(project);
    await saveProjects();
    return sendJson(res, 200, { ok: true, roots, scanned: found.length, projects: projectsView() });
  }

  if (pathname === "/api/projects" && method === "POST") {
    const body = await readBody(req);
    if (!body.path) {
      const err = new Error("path is required");
      err.statusCode = 400;
      throw err;
    }
    let project = await detectProject(body.path);
    if (!project) {
      const abs = path.resolve(body.path);
      const stat = await fsp.stat(abs).catch(() => null);
      if (!stat || !stat.isDirectory()) {
        const err = new Error("Directory not found");
        err.statusCode = 404;
        throw err;
      }
      project = {
        id: stableId(abs),
        name: body.name || path.basename(abs),
        path: abs,
        type: "custom",
        description: body.description || "",
        notes: ["Custom project folder."],
        startCommand: "",
        stopCommand: "",
        urlPattern: "",
        detectedStartCommand: "",
        createdAt: nowIso(),
        updatedAt: nowIso()
      };
    }
    if (body.name) project.name = body.name;
    if (body.startCommand !== undefined) project.startCommand = body.startCommand;
    if (body.stopCommand !== undefined) project.stopCommand = body.stopCommand;
    if (body.urlPattern !== undefined) project.urlPattern = body.urlPattern;
    if (body.notes !== undefined) project.notes = Array.isArray(body.notes) ? body.notes : [body.notes];
    await upsertProject(project);
    await saveProjects();
    return sendJson(res, 200, { ok: true, project: projectView(projectsView().find((p) => p.id === project.id) || project) });
  }

  const projectMatch = pathname.match(/^\/api\/projects\/([^/]+)(\/(start|stop|restart))?$/);
  if (projectMatch) {
    const project = projectsView().find((p) => p.id === decodeURIComponent(projectMatch[1]));
    if (!project) {
      const err = new Error("Project not found");
      err.statusCode = 404;
      throw err;
    }
    const action = projectMatch[3];
    if (!action && method === "PATCH") {
      const body = await readBody(req);
      const stored = projects.find((p) => p.id === project.id);
      if (!stored) throw new Error("Project not found");
      for (const key of ["name", "startCommand", "stopCommand", "urlPattern", "description"]) {
        if (body[key] !== undefined) stored[key] = body[key];
      }
      if (body.notes !== undefined) stored.notes = Array.isArray(body.notes) ? body.notes : [body.notes];
      stored.updatedAt = nowIso();
      await saveProjects();
      return sendJson(res, 200, { ok: true, project: projectView(projectsView().find((p) => p.id === stored.id) || stored) });
    }
    if (!action && method === "DELETE") {
      const active = activeRunForProject(project.id);
      if (active) stopRun(active);
      projects = projects.filter((p) => p.id !== project.id);
      await saveProjects();
      return sendJson(res, 200, { ok: true });
    }
    if (action === "start" && method === "POST") {
      const body = await readBody(req);
      const run = startRun(project, body.command);
      return sendJson(res, 200, { ok: true, run: serializeRun(run), project: projectView(projectsView().find((p) => p.id === project.id) || project) });
    }
    if (action === "stop" && method === "POST") {
      const run = activeRunForProject(project.id);
      if (!run) return sendJson(res, 200, { ok: true, stopped: false });
      stopRun(run);
      return sendJson(res, 200, { ok: true, stopped: true, run: serializeRun(run) });
    }
    if (action === "restart" && method === "POST") {
      const active = activeRunForProject(project.id);
      if (active) stopRun(active);
      setTimeout(() => {
        try {
          startRun(project);
        } catch {}
      }, 900);
      return sendJson(res, 200, { ok: true, restarting: true });
    }
  }

  if (pathname === "/api/runs" && method === "GET") {
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") || 100)));
    return sendJson(res, 200, { ok: true, runs: runsView(limit) });
  }

  const runLogMatch = pathname.match(/^\/api\/runs\/([^/]+)\/logs$/);
  if (runLogMatch && method === "GET") {
    const run = runs.get(decodeURIComponent(runLogMatch[1]));
    if (!run) {
      const err = new Error("Run not found");
      err.statusCode = 404;
      throw err;
    }
    const lines = Math.min(1000, Math.max(1, Number(url.searchParams.get("lines") || 200)));
    const logs = tailText(await tailFile(run.logFile, 1024 * 1024), lines);
    return sendJson(res, 200, { ok: true, run: serializeRun(run), logs });
  }

  const runStopMatch = pathname.match(/^\/api\/runs\/([^/]+)\/stop$/);
  if (runStopMatch && method === "POST") {
    const run = runs.get(decodeURIComponent(runStopMatch[1]));
    if (!run) {
      const err = new Error("Run not found");
      err.statusCode = 404;
      throw err;
    }
    stopRun(run);
    return sendJson(res, 200, { ok: true, run: serializeRun(run) });
  }

  if (pathname === "/api/fs/list" && method === "GET") {
    return sendJson(res, 200, { ok: true, ...(await listDirectories(url.searchParams.get("path") || "")) });
  }

  if (pathname === "/api/fs/open" && method === "POST") {
    const body = await readBody(req);
    return sendJson(res, 200, await openPath(body.path));
  }

  if (pathname === "/api/settings" && method === "GET") {
    return sendJson(res, 200, { ok: true, settings: publicSettings() });
  }

  if (pathname === "/api/settings" && method === "PUT") {
    const body = await readBody(req);
    if (Array.isArray(body.roots)) settings.roots = body.roots.map((p) => String(p).trim()).filter(Boolean);
    if (body.ai && typeof body.ai === "object") {
      settings.ai = settings.ai || {};
      for (const key of ["enabled", "baseUrl", "model", "apiKey"]) {
        if (body.ai[key] !== undefined) settings.ai[key] = body.ai[key];
      }
    }
    await writeJson(SETTINGS_FILE, settings);
    return sendJson(res, 200, { ok: true, settings: publicSettings() });
  }

  if (pathname === "/api/chat" && method === "POST") {
    const body = await readBody(req);
    return sendJson(res, 200, await handleChat(body));
  }

  const err = new Error("Not found");
  err.statusCode = 404;
  throw err;
}

async function main() {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await fsp.mkdir(LOG_DIR, { recursive: true });
  await fsp.mkdir(PUBLIC_DIR, { recursive: true });

  settings = await readJson(SETTINGS_FILE, null) || JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  if (!settings.ai) settings.ai = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.ai));
  projects = await readJson(PROJECTS_FILE, []) || [];
  await loadRuns();
  pinokioHome = await resolvePinokioHome();

  try {
    const { found } = await scanRoots();
    if (projects.length === 0 && found.length) {
      for (const project of found) await upsertProject(project);
      await saveProjects();
    }
  } catch (err) {
    console.error("Initial project scan failed:", err);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname.startsWith("/api/")) {
        await handleApi(req, res, url);
      } else if (req.method === "GET" || req.method === "HEAD") {
        await serveStatic(req, res, url.pathname);
      } else {
        sendJson(res, 405, { ok: false, error: "Method not allowed" });
      }
    } catch (err) {
      sendError(res, err);
    }
  });

  const requestedPort = Number(process.env.ASSIST_PORT || process.env.PORT || 4173);
  const listen = (port) => new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server.address().port));
  });

  let port = requestedPort;
  try {
    port = await listen(requestedPort);
  } catch (err) {
    if (err.code === "EADDRINUSE") {
      console.log(`Port ${requestedPort} is already in use; falling back to an available port.`);
      port = await listen(0);
    } else {
      throw err;
    }
  }
  console.log(`Assist is running at http://127.0.0.1:${port}`);
  console.log(`Pinokio home: ${pinokioHome || "not detected"}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
