const state = {
  overview: null,
  projects: [],
  runs: [],
  settings: null,
  currentTab: "overview",
  selectedRunId: null,
  projectFilter: "",
  chatHistory: []
};

const $ = (sel) => document.querySelector(sel);
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;"
}[ch]));

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "content-type": "application/json" },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function statusPill(status) {
  const map = {
    running: ["pill-warn", "running"],
    stopping: ["pill-warn", "stopping"],
    success: ["pill-ok", "success"],
    failed: ["pill-bad", "failed"],
    stopped: ["pill-muted", "stopped"],
    interrupted: ["pill-muted", "interrupted"],
    idle: ["pill-muted", "idle"]
  };
  const [cls, label] = map[status] || ["pill-muted", status || "unknown"];
  return `<span class="pill ${cls}">${esc(label)}</span>`;
}

function fmtTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString();
}
function fmtDuration(run) {
  if (!run || !run.startedAt) return "";
  const end = run.endedAt ? new Date(run.endedAt) : new Date();
  const sec = Math.max(0, Math.floor((end - new Date(run.startedAt)) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`;
  return `${Math.floor(min / 60)}h ${min % 60}m`;
}

async function loadOverview() {
  try {
    const data = await api("/api/overview");
    state.overview = data;
    renderOverview();
    updateAiStatus();
  } catch (err) {
    $("#serverStatus").textContent = "offline";
    $("#serverStatus").className = "pill pill-bad";
  }
}

function renderOverview() {
  const o = state.overview;
  if (!o) return;
  $("#serverStatus").textContent = "online";
  $("#serverStatus").className = "pill pill-ok";

  const stats = o.stats || {};
  $("#statsGrid").innerHTML = `
    <div class="stat"><div class="label">Projects</div><div class="value">${stats.projects || 0}</div><div class="hint">discovered folders</div></div>
    <div class="stat"><div class="label">Running</div><div class="value">${stats.running || 0}</div><div class="hint">active processes</div></div>
    <div class="stat"><div class="label">Failed (24h)</div><div class="value">${stats.failed24h || 0}</div><div class="hint">recent failures</div></div>
    <div class="stat"><div class="label">AI</div><div class="value">${o.ai && o.ai.configured ? "On" : "Local"}</div><div class="hint">${esc(o.ai && o.ai.model ? o.ai.model : "built-in assist")}</div></div>
  `;

  $("#envInfo").innerHTML = `
    <div class="row"><span class="key">Pinokio home</span><span>${esc(o.pinokioHome || "not detected")}</span></div>
    <div class="row"><span class="key">Uptime</span><span>${Math.floor(o.uptime || 0)}s</span></div>
    <div class="row"><span class="key">AI endpoint</span><span>${esc(o.ai && o.ai.baseUrl ? o.ai.baseUrl : "not configured")}</span></div>
    <div class="row"><span class="key">API key</span><span>${o.ai && o.ai.apiKeySet ? "set" : "not set"}</span></div>
  `;
}

function updateAiStatus() {
  const ai = state.overview && state.overview.ai;
  const el = $("#aiStatus");
  if (!el) return;
  if (ai && ai.configured) {
    el.textContent = `AI · ${ai.model}`;
    el.className = "pill pill-ok";
  } else {
    el.textContent = "local mode";
    el.className = "pill pill-muted";
  }
}

async function loadProjects() {
  try {
    const data = await api("/api/projects");
    state.projects = data.projects || [];
    renderProjects();
  } catch (err) {
    $("#projectList").innerHTML = `<div class="empty error-text">${esc(err.message)}</div>`;
  }
}

function renderProjects() {
  const filter = state.projectFilter.trim().toLowerCase();
  const projects = state.projects.filter((p) => !filter || p.name.toLowerCase().includes(filter) || p.path.toLowerCase().includes(filter));
  $("#projectCount").textContent = `${projects.length} shown`;
  if (!projects.length) {
    $("#projectList").innerHTML = `<div class="empty">No projects yet. Scan Pinokio folders or add a project path.</div>`;
    return;
  }
  $("#projectList").innerHTML = projects.map((p) => `
    <div class="project-card">
      <div class="project-main">
        <h3>${esc(p.name)}</h3>
        <div class="badges">
          <span class="pill pill-info">${esc(p.type)}</span>
          ${statusPill(p.status)}
          ${p.url ? `<a class="pill pill-ok" href="${esc(p.url)}" target="_blank" rel="noreferrer">open ${esc(p.url)}</a>` : ""}
        </div>
        <div class="project-path">${esc(p.path)}</div>
        ${p.description ? `<div class="project-desc">${esc(p.description)}</div>` : ""}
        <div class="project-command">${esc(p.command || "no command detected")}</div>
        ${p.lastRun ? `<div class="project-desc">Last run: ${esc(p.lastRun.status)} · ${esc(fmtTime(p.lastRun.startedAt))} · ${esc(fmtDuration(p.lastRun))}</div>` : ""}
      </div>
      <div class="project-actions">
        <button class="btn small primary" data-action="start" data-id="${esc(p.id)}">Start</button>
        <button class="btn small" data-action="stop" data-id="${esc(p.id)}">Stop</button>
        <button class="btn small" data-action="restart" data-id="${esc(p.id)}">Restart</button>
        <button class="btn small" data-action="logs" data-id="${esc(p.id)}">Logs</button>
        <button class="btn small" data-action="edit" data-id="${esc(p.id)}">Edit</button>
        <button class="btn small" data-action="open" data-id="${esc(p.id)}">Open</button>
      </div>
    </div>
  `).join("");
}

async function loadRuns() {
  try {
    const data = await api("/api/runs?limit=200");
    state.runs = data.runs || [];
    renderRuns();
    if (state.selectedRunId) await refreshLogs(false);
  } catch (err) {
    $("#allRuns").innerHTML = `<div class="empty error-text">${esc(err.message)}</div>`;
  }
}

function renderRunItem(run, compact = false) {
  return `
    <div class="run-item" data-run-id="${esc(run.id)}">
      <div>${statusPill(run.status)}</div>
      <div>
        <div class="name">${esc(run.projectName)}</div>
        <div class="cmd">${esc(run.command)}</div>
        <div class="meta">${esc(fmtTime(run.startedAt))} · ${esc(fmtDuration(run))}${run.url ? ` · ${esc(run.url)}` : ""}</div>
      </div>
      <div>${compact ? "" : `<button class="btn small" data-run-action="logs" data-run-id="${esc(run.id)}">Logs</button>`}</div>
    </div>
  `;
}

function renderRuns() {
  const runs = state.runs;
  $("#allRuns").innerHTML = runs.length ? runs.map((r) => renderRunItem(r)).join("") : `<div class="empty">No runs yet.</div>`;
  const recent = runs.slice(0, 8);
  $("#recentRuns").innerHTML = recent.length ? recent.map((r) => renderRunItem(r, true)).join("") : `<div class="empty">No runs yet.</div>`;
}

async function refreshLogs(scroll = true) {
  if (!state.selectedRunId) {
    $("#logView").textContent = "Select a run to view logs.";
    $("#logMeta").textContent = "";
    return;
  }
  try {
    const data = await api(`/api/runs/${encodeURIComponent(state.selectedRunId)}/logs?lines=400`);
    const run = data.run;
    $("#logMeta").innerHTML = `${esc(run.projectName)} · ${statusPill(run.status)} · ${esc(run.command)} · ${esc(fmtTime(run.startedAt))}`;
    $("#logView").textContent = data.logs || "Log is empty.";
    if (scroll) $("#logView").scrollTop = $("#logView").scrollHeight;
  } catch (err) {
    $("#logView").textContent = err.message;
  }
}

function setTab(name) {
  state.currentTab = name;
  document.querySelectorAll(".tab").forEach((el) => el.classList.toggle("active", el.dataset.tab === name));
  document.querySelectorAll(".tab-page").forEach((el) => el.classList.toggle("active", el.id === `tab-${name}`));
  if (name === "projects") loadProjects();
  if (name === "runs") loadRuns();
  if (name === "assistant") updateAssistantContext();
}

function openModal(html) {
  $("#modalBox").innerHTML = html;
  $("#modalBackdrop").classList.remove("hidden");
}
function closeModal() {
  $("#modalBackdrop").classList.add("hidden");
  $("#modalBox").innerHTML = "";
}

function projectById(id) {
  return state.projects.find((p) => p.id === id) || null;
}

function openEditProject(project) {
  openModal(`
    <h2>Edit project</h2>
    <div class="form-grid">
      <div class="field"><label>Name</label><input id="editName" class="input" value="${esc(project.name)}" /></div>
      <div class="field"><label>Path</label><input class="input" value="${esc(project.path)}" disabled /></div>
      <div class="field"><label>Start command</label><input id="editStart" class="input" value="${esc(project.startCommand || "")}" placeholder="${esc(project.detectedStartCommand || "npm run dev")}" /></div>
      <div class="field"><label>Stop command (optional)</label><input id="editStop" class="input" value="${esc(project.stopCommand || "")}" /></div>
      <div class="field"><label>Notes (one per line)</label><textarea id="editNotes" class="input" rows="3">${esc((project.notes || []).join("\n"))}</textarea></div>
    </div>
    <div class="form-actions">
      <button class="btn" id="editCancel">Cancel</button>
      <button class="btn primary" id="editSave">Save</button>
    </div>
  `);
  $("#editCancel").onclick = closeModal;
  $("#editSave").onclick = async () => {
    const body = {
      name: $("#editName").value.trim(),
      startCommand: $("#editStart").value.trim(),
      stopCommand: $("#editStop").value.trim(),
      notes: $("#editNotes").value.split("\n").map((s) => s.trim()).filter(Boolean)
    };
    try {
      await api(`/api/projects/${encodeURIComponent(project.id)}`, { method: "PATCH", body });
      closeModal();
      await loadProjects();
    } catch (err) {
      alert(err.message);
    }
  };
}

async function openAddProjectModal() {
  openModal(`
    <h2>Add project</h2>
    <div class="form-grid">
      <div class="field">
        <label>Project folder</label>
        <div class="path-picker">
          <input id="addPath" class="input" placeholder="F:\\path\\to\\project" />
          <button class="btn" id="browseBtn">Browse</button>
        </div>
        <div id="dirPicker" class="hidden">
          <div class="dir-list" id="dirList"></div>
          <div class="form-actions" style="margin-top:8px">
            <button class="btn small" id="dirUp">Up</button>
            <button class="btn small primary" id="dirSelect">Use this folder</button>
          </div>
        </div>
      </div>
      <div class="field"><label>Name (optional)</label><input id="addName" class="input" placeholder="Leave blank to auto-detect" /></div>
      <div class="field"><label>Start command (optional)</label><input id="addStart" class="input" placeholder="Auto-detected when possible" /></div>
    </div>
    <div class="form-actions">
      <button class="btn" id="addCancel">Cancel</button>
      <button class="btn primary" id="addSave">Add project</button>
    </div>
  `);
  let currentDir = "";
  const loadDirs = async (target) => {
    const data = await api(`/api/fs/list?path=${encodeURIComponent(target || "")}`);
    currentDir = data.path;
    $("#dirList").innerHTML = data.dirs.map((d) => `<div class="dir-item" data-path="${esc(d.path)}">${esc(d.name)}</div>`).join("") || `<div class="empty">No subfolders</div>`;
    $("#dirList").querySelectorAll(".dir-item").forEach((el) => {
      el.onclick = () => loadDirs(el.dataset.path);
    });
  };
  $("#browseBtn").onclick = async () => {
    $("#dirPicker").classList.remove("hidden");
    await loadDirs($("#addPath").value || "");
  };
  $("#dirUp").onclick = async () => {
    const parent = await api(`/api/fs/list?path=${encodeURIComponent(currentDir)}`);
    if (parent.parent) await loadDirs(parent.parent);
  };
  $("#dirSelect").onclick = () => {
    $("#addPath").value = currentDir;
    $("#dirPicker").classList.add("hidden");
  };
  $("#addCancel").onclick = closeModal;
  $("#addSave").onclick = async () => {
    const pathValue = $("#addPath").value.trim();
    if (!pathValue) return alert("Choose a project folder.");
    try {
      await api("/api/projects", {
        method: "POST",
        body: {
          path: pathValue,
          name: $("#addName").value.trim() || undefined,
          startCommand: $("#addStart").value.trim() || undefined
        }
      });
      closeModal();
      await loadProjects();
    } catch (err) {
      alert(err.message);
    }
  };
}

async function openSettings() {
  let settings = state.settings;
  if (!settings) settings = (await api("/api/settings")).settings;
  const ai = settings.ai || {};
  openModal(`
    <h2>Settings</h2>
    <div class="form-grid">
      <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="setEnabled" ${ai.enabled ? "checked" : ""} /> Enable AI provider</label>
      <div class="field"><label>OpenAI-compatible base URL</label><input id="setBaseUrl" class="input" value="${esc(ai.baseUrl || "")}" placeholder="http://127.0.0.1:11434/v1" /></div>
      <div class="field"><label>Model</label><input id="setModel" class="input" value="${esc(ai.model || "")}" placeholder="llama3.1" /></div>
      <div class="field"><label>API key (optional)</label><input id="setApiKey" class="input" type="password" placeholder="${ai.apiKeySet ? "already set — leave blank to keep" : "sk-..."}" /></div>
      ${ai.apiKeySet ? `<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="setClearKey" /> Clear saved API key</label>` : ""}
      <div class="field"><label>Project roots (one per line)</label><textarea id="setRoots" class="input" rows="4">${esc((settings.roots || []).join("\n"))}</textarea></div>
      <div class="muted small">Leave roots blank to scan Pinokio api/plugin folders automatically.</div>
    </div>
    <div class="form-actions">
      <button class="btn" id="setCancel">Cancel</button>
      <button class="btn primary" id="setSave">Save</button>
    </div>
  `);
  $("#setCancel").onclick = closeModal;
  $("#setSave").onclick = async () => {
    const aiBody = {
      enabled: $("#setEnabled").checked,
      baseUrl: $("#setBaseUrl").value.trim(),
      model: $("#setModel").value.trim()
    };
    const clearKey = $("#setClearKey") && $("#setClearKey").checked;
    const apiKeyValue = $("#setApiKey").value;
    if (clearKey) aiBody.apiKey = "";
    else if (apiKeyValue) aiBody.apiKey = apiKeyValue;
    const body = {
      roots: $("#setRoots").value.split("\n").map((s) => s.trim()).filter(Boolean),
      ai: aiBody
    };
    try {
      const data = await api("/api/settings", { method: "PUT", body });
      state.settings = data.settings;
      closeModal();
      await loadOverview();
    } catch (err) {
      alert(err.message);
    }
  };
}

function updateAssistantContext() {
  const running = state.projects.filter((p) => p.status === "running" || p.status === "stopping");
  $("#assistantContext").innerHTML = `
    <div>Projects: ${state.projects.length}</div>
    <div>Running: ${running.length ? running.map((p) => esc(p.name)).join(", ") : "none"}</div>
    <div>AI: ${state.overview && state.overview.ai && state.overview.ai.configured ? "configured" : "local mode"}</div>
    <div style="margin-top:8px">Try: <code>status</code>, <code>projects</code>, <code>start &lt;name&gt;</code>, <code>logs &lt;name&gt;</code></div>
  `;
}

function addChatMessage(role, text) {
  const log = $("#chatLog");
  const div = document.createElement("div");
  div.className = `msg ${role}`;
  div.innerHTML = `<span class="who">${role === "user" ? "You" : "Assist"}</span>${esc(text)}`;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

async function sendChat() {
  const input = $("#chatInput");
  const message = input.value.trim();
  if (!message) return;
  input.value = "";
  addChatMessage("user", message);
  state.chatHistory.push({ role: "user", content: message });
  try {
    const data = await api("/api/chat", {
      method: "POST",
      body: { message, history: state.chatHistory.slice(-12) }
    });
    addChatMessage("assistant", data.reply || "(empty response)");
    state.chatHistory.push({ role: "assistant", content: data.reply || "" });
    if (data.action && ["start", "stop", "restart"].includes(data.action.type)) {
      await Promise.all([loadProjects(), loadRuns(), loadOverview()]);
    }
  } catch (err) {
    addChatMessage("assistant", `Error: ${err.message}`);
  }
}

async function projectAction(id, action) {
  const project = projectById(id);
  if (!project) return;
  try {
    if (action === "edit") return openEditProject(project);
    if (action === "open") {
      await api("/api/fs/open", { method: "POST", body: { path: project.path } });
      return;
    }
    if (action === "logs") {
      setTab("runs");
      const run = project.lastRun || project.activeRun;
      if (run) state.selectedRunId = run.id;
      await loadRuns();
      return;
    }
    await api(`/api/projects/${encodeURIComponent(id)}/${action}`, { method: "POST", body: {} });
    await Promise.all([loadProjects(), loadRuns(), loadOverview()]);
  } catch (err) {
    alert(err.message);
  }
}

function bindEvents() {
  document.querySelectorAll(".tab").forEach((el) => {
    el.onclick = () => setTab(el.dataset.tab);
  });
  $("#scanBtn").onclick = async () => {
    $("#scanBtn").disabled = true;
    try {
      await api("/api/projects/scan", { method: "POST", body: {} });
      await Promise.all([loadProjects(), loadOverview()]);
    } catch (err) {
      alert(err.message);
    } finally {
      $("#scanBtn").disabled = false;
    }
  };
  $("#addProjectBtn").onclick = openAddProjectModal;
  $("#settingsBtn").onclick = openSettings;
  $("#refreshRunsBtn").onclick = loadRuns;
  $("#refreshAllRunsBtn").onclick = loadRuns;
  $("#refreshLogsBtn").onclick = () => refreshLogs(true);
  $("#stopRunBtn").onclick = async () => {
    if (!state.selectedRunId) return;
    try {
      await api(`/api/runs/${encodeURIComponent(state.selectedRunId)}/stop`, { method: "POST", body: {} });
      await Promise.all([loadRuns(), loadProjects(), loadOverview()]);
    } catch (err) {
      alert(err.message);
    }
  };
  $("#projectFilter").oninput = (e) => {
    state.projectFilter = e.target.value;
    renderProjects();
  };
  $("#projectList").onclick = (e) => {
    const btn = e.target.closest("[data-action]");
    if (btn) projectAction(btn.dataset.id, btn.dataset.action);
  };
  $("#allRuns").onclick = (e) => {
    const item = e.target.closest(".run-item");
    const logsBtn = e.target.closest("[data-run-action='logs']");
    if (logsBtn) {
      e.stopPropagation();
      state.selectedRunId = logsBtn.dataset.runId;
      refreshLogs(true);
      return;
    }
    if (item) {
      state.selectedRunId = item.dataset.runId;
      refreshLogs(true);
    }
  };
  $("#recentRuns").onclick = (e) => {
    const item = e.target.closest(".run-item");
    if (item) {
      state.selectedRunId = item.dataset.runId;
      setTab("runs");
    }
  };
  $("#chatSendBtn").onclick = sendChat;
  $("#chatInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") sendChat();
  });
  $("#modalBackdrop").onclick = (e) => {
    if (e.target.id === "modalBackdrop") closeModal();
  };
}

async function init() {
  bindEvents();
  addChatMessage("assistant", "Assist is online. Scan projects or add a folder to get started.");
  await Promise.all([loadOverview(), loadProjects(), loadRuns(), (async () => { state.settings = (await api("/api/settings")).settings; })()]);
  updateAssistantContext();
  setInterval(async () => {
    await Promise.all([loadOverview(), loadProjects(), loadRuns()]);
    if (state.currentTab === "assistant") updateAssistantContext();
  }, 4000);
}

init().catch((err) => {
  document.body.innerHTML = `<div style="padding:40px;font-family:monospace">Failed to start Assist UI: ${esc(err.message)}</div>`;
});
