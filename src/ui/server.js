/**
 * Interface desktop: servidor local + janela do Chrome em modo aplicativo.
 * Uso: npm run ui            (abre a janela)
 *      npm run ui -- --no-window   (só mostra o endereço)
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { DEFAULT_CONFIG, FILES, withDefaults, readJsonIfExists, writeJson } = require("../config");
const { runInspection } = require("../inspector");
const { runPresentation } = require("../presenter");
const { generateRoteiro, defaultSelection, MOD_TYPES, OPENABLE_TYPES } = require("../roteiro-generator");
const { listVoices } = require("../tts");

const PUBLIC_DIR = path.join(__dirname, "public");
const TOKEN = crypto.randomBytes(18).toString("hex");
const COOKIE = "mcp_token";
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".mp4": "video/mp4",
  ".srt": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8"
};

const clients = new Set();
let onClientsChange = () => {};
let job = null;
let lastJob = null;
let voicesCache = null;

// ---------- Estado e eventos ----------

function loadConfig() {
  return withDefaults(readJsonIfExists(FILES.config, {}));
}

function outputInfo(config) {
  const dir = path.resolve(config.outputDir || "./output");
  const info = file => {
    const full = path.join(dir, file);
    if (!fs.existsSync(full)) return null;
    const stat = fs.statSync(full);
    return { name: file, size: stat.size, mtime: stat.mtimeMs, path: full };
  };
  return { dir, video: info("apresentacao-moodle.mp4"), srt: info("apresentacao-moodle.srt") };
}

function jobSummary({ withLogs = false } = {}) {
  const current = job || lastJob;
  if (!current) return null;
  const { kind, status, phase, message, scene, progress, waiting, error, result, logs, startedAt } = current;
  return { kind, status, phase, message, scene, progress, waiting, error, result, startedAt, ...(withLogs ? { logs } : {}) };
}

function send(res, event) {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

function broadcast(event) {
  for (const res of clients) send(res, event);
}

function publishJob() {
  broadcast({ type: "job", job: jobSummary() });
}

function handleEngineEvent(event) {
  if (!job) return;
  if (event.type === "preview") return broadcast(event);
  if (event.type === "log") {
    job.logs.push({ level: event.level, message: event.message, at: Date.now() });
    if (job.logs.length > 500) job.logs.shift();
    job.message = event.message;
    broadcast(event);
    return;
  }
  if (event.type === "phase") job.phase = event.phase;
  if (event.type === "scene") job.scene = { index: event.index, total: event.total, title: event.title };
  if (event.type === "progress") job.progress = { phase: event.phase, value: event.value };
  if (event.type === "done") job.result = event;
  publishJob();
}

function startJob(kind, work) {
  if (job) {
    const err = new Error("Já existe uma tarefa em andamento.");
    err.status = 409;
    throw err;
  }
  const controller = new AbortController();
  job = {
    kind,
    status: "running",
    phase: "starting",
    message: "",
    scene: null,
    progress: null,
    waiting: false,
    error: null,
    result: null,
    logs: [],
    startedAt: Date.now(),
    controller,
    ready: null
  };
  const current = job;
  const waitForReady = () => new Promise((resolve, reject) => {
    current.waiting = true;
    current.ready = resolve;
    controller.signal.addEventListener("abort", () => reject(new Error("Operação cancelada.")), { once: true });
    publishJob();
  });

  publishJob();
  work({ signal: controller.signal, waitForReady, onEvent: handleEngineEvent })
    .then(result => {
      current.status = "done";
      current.result = current.result || result || null;
    })
    .catch(err => {
      current.status = controller.signal.aborted ? "cancelled" : "error";
      current.error = controller.signal.aborted ? "Operação cancelada." : err.message;
      const entry = { level: "error", message: current.error, at: Date.now() };
      current.logs.push(entry);
      broadcast({ type: "log", ...entry });
    })
    .finally(() => {
      current.waiting = false;
      lastJob = current;
      job = null;
      publishJob();
      onClientsChange(); // se a janela já foi fechada, encerra agora que a tarefa terminou
    });
}

// ---------- HTTP ----------

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": MIME[".json"], "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", chunk => {
      size += chunk.length;
      if (size > 5 * 1024 * 1024) {
        reject(Object.assign(new Error("Requisição muito grande."), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(Object.assign(new Error("JSON inválido."), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function getCookie(req, name) {
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

function authorized(req) {
  const cookie = getCookie(req, COOKIE);
  return cookie && cookie.length === TOKEN.length && crypto.timingSafeEqual(Buffer.from(cookie), Buffer.from(TOKEN));
}

/** Envia um arquivo com suporte a Range (necessário para avançar no vídeo). */
function sendFile(req, res, file) {
  const stat = fs.statSync(file);
  const type = MIME[path.extname(file)] || "application/octet-stream";
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : stat.size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : stat.size - 1;
    start = Math.max(0, start);
    end = Math.min(end, stat.size - 1);
    if (start > end) {
      res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
      return res.end();
    }
    res.writeHead(206, {
      "Content-Type": type,
      "Content-Length": end - start + 1,
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store"
    });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { "Content-Type": type, "Content-Length": stat.size, "Accept-Ranges": "bytes", "Cache-Control": "no-store" });
  fs.createReadStream(file).pipe(res);
}

function requireCourse(config) {
  if (!config.courseUrl) throw Object.assign(new Error("Informe a URL do curso na aba Configuração."), { status: 400 });
}

const routes = {
  "GET /api/state": () => {
    const config = loadConfig();
    const inspected = readJsonIfExists(FILES.inspected);
    const savedSelection = readJsonIfExists(FILES.selection);
    return {
      configExists: fs.existsSync(FILES.config),
      config,
      defaults: DEFAULT_CONFIG,
      inspected,
      selection: inspected ? mergeSelection(defaultSelection(inspected), savedSelection) : savedSelection,
      roteiro: readJsonIfExists(FILES.roteiro),
      job: jobSummary({ withLogs: true }),
      output: outputInfo(config),
      modTypes: MOD_TYPES,
      openableTypes: [...OPENABLE_TYPES]
    };
  },

  "PUT /api/config": async req => {
    const body = await readBody(req);
    const config = withDefaults(body);
    writeJson(FILES.config, config);
    return { config };
  },

  "PUT /api/roteiro": async req => {
    const body = await readBody(req);
    if (!Array.isArray(body.steps)) throw Object.assign(new Error("Roteiro inválido: falta a lista de cenas."), { status: 400 });
    writeJson(FILES.roteiro, body);
    return { roteiro: body };
  },

  "PUT /api/selection": async req => {
    const body = await readBody(req);
    writeJson(FILES.selection, body);
    return { selection: body };
  },

  "POST /api/generate": async req => {
    const { selection } = await readBody(req);
    const inspected = readJsonIfExists(FILES.inspected);
    if (!inspected) throw Object.assign(new Error("Inspecione o curso antes de gerar o roteiro."), { status: 400 });
    if (selection) writeJson(FILES.selection, selection);
    const roteiro = generateRoteiro(inspected, selection || {});
    writeJson(FILES.roteiro, roteiro);
    return { roteiro };
  },

  "POST /api/inspect": () => {
    const config = loadConfig();
    requireCourse(config);
    startJob("inspect", async options => {
      const data = await runInspection({ config, ...options });
      writeJson(FILES.inspected, data);
      return { sections: data.sections.length };
    });
    return { ok: true };
  },

  "POST /api/record": () => {
    const config = loadConfig();
    requireCourse(config);
    const roteiro = readJsonIfExists(FILES.roteiro);
    if (!roteiro) throw Object.assign(new Error("Gere ou crie um roteiro antes de gravar."), { status: 400 });
    startJob("record", options => runPresentation({ config, roteiro, ...options }));
    return { ok: true };
  },

  "POST /api/continue": () => {
    if (!job?.waiting) throw Object.assign(new Error("Nenhuma tarefa aguardando confirmação."), { status: 409 });
    job.waiting = false;
    job.ready();
    publishJob();
    return { ok: true };
  },

  "POST /api/cancel": () => {
    if (!job) throw Object.assign(new Error("Nenhuma tarefa em andamento."), { status: 409 });
    job.controller.abort();
    return { ok: true };
  },

  "GET /api/voices": async () => {
    if (!voicesCache) voicesCache = await listVoices();
    return { voices: voicesCache };
  }
};

/** Mantém escolhas salvas e completa com padrões para itens novos do curso. */
function mergeSelection(defaults, saved) {
  if (!saved) return defaults;
  const result = { options: { ...defaults.options, ...(saved.options || {}) }, sections: {} };
  for (const [number, section] of Object.entries(defaults.sections)) {
    const prev = saved.sections?.[number];
    result.sections[number] = {
      include: prev?.include ?? section.include,
      activities: { ...section.activities, ...pick(prev?.activities, Object.keys(section.activities)) }
    };
  }
  return result;
}

function pick(obj, keys) {
  const out = {};
  for (const key of keys) if (obj && key in obj) out[key] = obj[key];
  return out;
}

async function handle(req, res) {
  const url = new URL(req.url, "http://127.0.0.1");

  // Entrada inicial: troca o token da URL por um cookie e limpa o endereço.
  if (req.method === "GET" && url.pathname === "/" && url.searchParams.get("token") === TOKEN) {
    res.writeHead(302, {
      "Set-Cookie": `${COOKIE}=${TOKEN}; HttpOnly; SameSite=Strict; Path=/`,
      Location: "/"
    });
    return res.end();
  }
  if (!authorized(req)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Acesso negado. Abra a interface pelo endereço mostrado no terminal.");
  }

  if (req.method === "GET" && url.pathname === "/api/events") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    clients.add(res);
    onClientsChange();
    send(res, { type: "job", job: jobSummary({ withLogs: true }) });
    const keepAlive = setInterval(() => res.write(": ping\n\n"), 20000);
    req.on("close", () => {
      clearInterval(keepAlive);
      clients.delete(res);
      onClientsChange();
    });
    return;
  }

  const route = routes[`${req.method} ${url.pathname}`];
  if (route) {
    try {
      sendJson(res, 200, await route(req));
    } catch (err) {
      sendJson(res, err.status || 500, { error: err.message });
    }
    return;
  }

  if (req.method === "GET" && url.pathname.startsWith("/output/")) {
    const { dir } = outputInfo(loadConfig());
    const name = path.basename(decodeURIComponent(url.pathname.slice("/output/".length)));
    const file = path.join(dir, name);
    if (/^apresentacao-moodle\.(mp4|srt)$/.test(name) && fs.existsSync(file)) return sendFile(req, res, file);
  }

  if (req.method === "GET") {
    const name = url.pathname === "/" ? "index.html" : path.basename(url.pathname);
    const file = path.join(PUBLIC_DIR, name);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return sendFile(req, res, file);
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Não encontrado.");
}

function openWindow(url, chromePath) {
  const profile = path.resolve(".ui-profile");
  const child = spawn(chromePath, [
    `--app=${url}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1320,920"
  ], { stdio: "ignore" });
  child.on("error", err => console.warn(`Não foi possível abrir a janela (${err.message}). Abra o endereço acima no navegador.`));
  return child;
}

function main() {
  const server = http.createServer((req, res) => {
    handle(req, res).catch(err => {
      if (!res.headersSent) sendJson(res, 500, { error: err.message });
    });
  });

  server.listen(Number(process.env.MCP_UI_PORT) || 0, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${server.address().port}/?token=${TOKEN}`;
    console.log("Moodle Course Presenter — interface desktop");
    console.log(`Endereço: ${url}`);

    const shutdown = () => {
      job?.controller.abort();
      for (const res of clients) res.end();
      server.close();
      setTimeout(() => process.exit(0), 1500).unref();
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);

    if (process.argv.includes("--no-window")) return;
    const chromePath = loadConfig().chromePath;
    if (!chromePath || !fs.existsSync(chromePath)) {
      console.warn("Chrome não encontrado em chromePath; abra o endereço acima no navegador.");
      return;
    }
    openWindow(url, chromePath);

    // Encerra quando a janela fecha: a página mantém uma conexão de eventos aberta.
    // (O processo do Chrome não serve de sinal: se já houver uma janela com o mesmo
    // perfil, ele entrega o endereço a ela e termina na hora.)
    let connected = false;
    let closeTimer = null;
    onClientsChange = () => {
      if (clients.size) {
        connected = true;
        clearTimeout(closeTimer);
        closeTimer = null;
      } else if (connected && !closeTimer) {
        closeTimer = setTimeout(() => {
          if (clients.size || job) return;
          console.log("Janela fechada. Encerrando.");
          shutdown();
        }, 8000);
      }
    };
  });
}

main();
