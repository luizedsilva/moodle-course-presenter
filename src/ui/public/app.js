"use strict";

const $ = sel => document.querySelector(sel);
const $$ = sel => [...document.querySelectorAll(sel)];

const state = {
  data: null,
  selection: null,
  roteiro: null,
  roteiroDirty: false,
  job: null,
  voicesLoaded: false
};

const MODE_LABELS = { mention: "Citar na seção", scene: "Cena própria", open: "Abrir página", skip: "Ignorar" };
const PHASES = {
  starting: "Iniciando...",
  tts: "Gerando narrações",
  browser: "Abrindo o Chrome",
  "waiting-login": "Aguardando login",
  inspecting: "Lendo o curso",
  recording: "Gravando",
  encoding: "Codificando o vídeo",
  mixing: "Sincronizando narração e legendas",
  done: "Concluído"
};

// ---------- Utilidades ----------

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key in el && typeof value !== "string") el[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erro ${res.status}`);
  return data;
}

let toastTimer;
function toast(message, kind = "") {
  const el = $("#toast");
  el.textContent = message;
  el.className = `toast ${kind}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, kind === "error" ? 7000 : 3500);
}

async function guarded(fn) {
  try {
    await fn();
  } catch (err) {
    toast(err.message, "error");
  }
}

function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

const getPath = (obj, path) => path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
function setPath(obj, path, value) {
  const keys = path.split(".");
  let cur = obj;
  keys.slice(0, -1).forEach(k => { cur = cur[k] ??= {}; });
  cur[keys[keys.length - 1]] = value;
}

function formatSeconds(ms) {
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s` : `${s} s`;
}

// ---------- Abas ----------

function showTab(name) {
  $$(".tabs button").forEach(b => b.setAttribute("aria-selected", String(b.dataset.tab === name)));
  $$(".panel").forEach(p => { p.hidden = p.id !== `tab-${name}`; });
  history.replaceState(null, "", `#${name}`);
  if (name === "config") loadVoices();
}

function initialTab() {
  const fromHash = location.hash.slice(1);
  if (["config", "course", "roteiro", "record"].includes(fromHash)) return fromHash;
  if (!state.data.config.courseUrl) return "config";
  if (!state.data.inspected || !state.roteiro) return "course";
  return "roteiro";
}

// ---------- Configuração ----------

function fillConfig() {
  const config = state.data.config;
  for (const input of $("#config-form").elements) {
    if (!input.name) continue;
    const value = getPath(config, input.name);
    if (input.type === "checkbox") input.checked = Boolean(value);
    else if (input.tagName === "SELECT") ensureOption(input, value);
    else input.value = value ?? "";
  }
}

function ensureOption(select, value) {
  if (value && ![...select.options].some(o => o.value === value)) select.append(h("option", { value }, value));
  select.value = value || "";
}

function readConfig() {
  const config = structuredClone(state.data.config);
  for (const input of $("#config-form").elements) {
    if (!input.name) continue;
    let value;
    if (input.type === "checkbox") value = input.checked;
    else if (input.type === "number") value = input.value === "" ? getPath(state.data.defaults, input.name) : Number(input.value);
    else value = input.value.trim();
    setPath(config, input.name, value);
  }
  return config;
}

async function loadVoices() {
  if (state.voicesLoaded) return;
  state.voicesLoaded = true;
  const select = $('[name="tts.voice"]');
  try {
    const { voices } = await api("GET", "/api/voices");
    const current = select.value || state.data.config.tts.voice;
    const pt = voices.filter(v => v.name.startsWith("pt-"));
    const others = voices.filter(v => !v.name.startsWith("pt-"));
    select.replaceChildren(
      h("optgroup", { label: "Português" }, pt.map(v => h("option", { value: v.name }, `${v.name} (${v.gender === "Female" ? "feminina" : "masculina"})`))),
      h("optgroup", { label: "Outros idiomas" }, others.map(v => h("option", { value: v.name }, v.name)))
    );
    ensureOption(select, current);
  } catch (err) {
    state.voicesLoaded = false;
    toast(`Não foi possível listar as vozes: ${err.message}`, "error");
  }
}

async function saveConfig() {
  const form = $("#config-form");
  if (!form.reportValidity()) return;
  const { config } = await api("PUT", "/api/config", readConfig());
  state.data.config = config;
  state.data.configExists = true;
  toast("Configuração salva.");
}

// ---------- Curso e seleção ----------

const saveSelection = debounce(() => guarded(() => api("PUT", "/api/selection", state.selection)), 600);

function renderCourse() {
  const inspected = state.data.inspected;
  $("#course-label").textContent = inspected ? inspected.courseName : "Nenhum curso inspecionado";
  $("#course-empty").hidden = Boolean(inspected);
  $("#course-content").hidden = !inspected;
  $("#btn-generate").disabled = !inspected;
  if (!inspected) {
    $("#inspect-info").textContent = "";
    return;
  }

  const total = inspected.sections.reduce((n, s) => n + s.activities.length, 0);

  // Inspeções feitas por versões anteriores (sem courseFormat) ou com seções vazias.
  const emptySections = inspected.sections.filter(s => s.number > 0 && !s.activities.length).length;
  const stale = !("courseFormat" in inspected) || emptySections > inspected.sections.length / 2;
  $("#inspect-stale").hidden = !stale;
  $("#inspect-stale-text").textContent = !("courseFormat" in inspected)
    ? " Ela foi feita por uma versão anterior, que não lia seções em páginas próprias (formato Tiles). Inspecione de novo antes de gerar o roteiro."
    : ` ${emptySections} seções ficaram sem atividades. Confira se a página do curso estava aberta e logada.`;
  $("#inspect-info").textContent =
    `${inspected.courseName} · ${inspected.sections.length} seções, ${total} atividades · inspecionado em ${new Date(inspected.inspectedAt || Date.now()).toLocaleString("pt-BR")}`;

  const options = state.selection.options;
  $("#opt-intro").checked = options.intro;
  $("#opt-outro").checked = options.outro;
  $("#opt-summary").checked = options.includeSummary;
  $("#opt-max").value = options.maxItemsPerSection;

  const { modTypes, openableTypes } = state.data;
  const typeName = modtype => {
    const label = modTypes[modtype]?.[1] || modtype || "item";
    return label.charAt(0).toUpperCase() + label.slice(1);
  };

  $("#sections").replaceChildren(...inspected.sections.map(section => {
    const sel = state.selection.sections[String(section.number)] ??= { include: true, activities: {} };
    const card = h("div", { class: `card section-card${sel.include ? "" : " excluded"}` });
    const counter = h("span", { class: "count muted" });
    const updateCount = () => {
      const used = Object.values(sel.activities).filter(m => m !== "skip").length;
      counter.textContent = `${used}/${section.activities.length} itens`;
    };

    const head = h("label", { class: "section-head" },
      h("input", {
        type: "checkbox",
        checked: sel.include,
        onchange: e => {
          sel.include = e.target.checked;
          card.classList.toggle("excluded", !sel.include);
          saveSelection();
        }
      }),
      h("div", {},
        h("div", { class: "title" }, section.title, section.hidden ? h("span", { class: "badge warn hidden-badge" }, "oculta para estudantes") : null),
        section.summary ? h("div", { class: "summary muted" }, section.summary.length > 180 ? `${section.summary.slice(0, 180)}…` : section.summary) : null
      ),
      counter
    );

    const rows = section.activities.map((activity, i) => {
      const key = activity.cmid ? String(activity.cmid) : `i${i}`;
      const openable = Boolean(activity.url) && openableTypes.includes(activity.modtype);
      const row = h("div", { class: "activity-row" });
      const select = h("select", {
        onchange: e => {
          sel.activities[key] = e.target.value;
          row.classList.toggle("skip", e.target.value === "skip");
          updateCount();
          saveSelection();
        }
      }, Object.entries(MODE_LABELS).map(([value, label]) =>
        h("option", { value, disabled: value === "open" && !openable }, label)));
      select.value = sel.activities[key] || "mention";
      row.classList.toggle("skip", select.value === "skip");
      row.append(
        h("span", { class: "type" }, typeName(activity.modtype)),
        h("span", { class: "name", title: activity.name }, activity.name || "(sem nome)",
          activity.hidden ? h("span", { class: "badge warn hidden-badge" }, "oculta") : null),
        select
      );
      return row;
    });

    updateCount();
    card.append(head, rows.length ? h("div", {}, rows) : h("p", { class: "no-activities muted" }, "Sem atividades visíveis."));
    return card;
  }));
}

function setAllSections(include) {
  Object.values(state.selection.sections).forEach(s => { s.include = include; });
  renderCourse();
  saveSelection();
}

async function generate() {
  if (!$("#inspect-stale").hidden && !confirm("A inspeção parece incompleta ou desatualizada, e o roteiro pode sair sem o conteúdo das seções. Gerar mesmo assim?")) return;
  if (state.roteiro && !confirm("Gerar um novo roteiro substitui o roteiro atual, incluindo textos editados. Continuar?")) return;
  const { roteiro } = await api("POST", "/api/generate", { selection: state.selection });
  state.roteiro = roteiro;
  state.roteiroDirty = false;
  renderRoteiro();
  showTab("roteiro");
  toast("Roteiro gerado. Revise as narrações antes de gravar.");
}

// ---------- Roteiro ----------

function estimateMs(scene) {
  const text = (scene.narration || "").trim();
  const speech = text ? 500 + text.length * 65 + 1200 : 0;
  const min = Number.isFinite(scene.waitMs) ? scene.waitMs : state.data.config.sceneDefaults.waitMs;
  return Math.max(min, speech);
}

function markDirty(dirty = true) {
  state.roteiroDirty = dirty;
  $("#roteiro-dirty").hidden = !dirty;
  updateRoteiroInfo();
}

function updateRoteiroInfo() {
  const r = state.roteiro;
  if (!r) {
    $("#roteiro-info").textContent = "";
    return;
  }
  const scenes = [r.intro, ...r.steps, r.outro].filter(Boolean);
  const total = scenes.reduce((sum, s) => sum + estimateMs(s), 0);
  $("#roteiro-info").textContent = `${scenes.length} cenas · duração estimada ${formatSeconds(total)}${r.course?.name ? ` · ${r.course.name}` : ""}`;
}

function sceneKind(scene, slot) {
  if (slot === "intro") return "Abertura";
  if (slot === "outro") return "Encerramento";
  if (scene.source?.mode === "open") return "Página";
  if (scene.source?.cmid) return "Atividade";
  if (scene.source) return "Seção";
  return "Cena";
}

function renderRoteiro() {
  const r = state.roteiro;
  $("#roteiro-empty").hidden = Boolean(r);
  $("#btn-add-scene").disabled = !r;
  $("#btn-save-roteiro").disabled = !r;
  $("#roteiro-dirty").hidden = !state.roteiroDirty;
  updateRoteiroInfo();
  if (!r) {
    $("#scenes").replaceChildren();
    return;
  }

  const items = [];
  if (r.intro) items.push({ scene: r.intro, slot: "intro" });
  r.steps.forEach((scene, index) => items.push({ scene, slot: "step", index }));
  if (r.outro) items.push({ scene: r.outro, slot: "outro" });

  $("#scenes").replaceChildren(...items.map(({ scene, slot, index }) => {
    const li = $("#tpl-scene").content.firstElementChild.cloneNode(true);
    li.classList.toggle("fixed", slot !== "step");
    li.querySelector(".scene-kind").textContent = sceneKind(scene, slot);

    const duration = li.querySelector(".scene-duration");
    const updateDuration = () => { duration.textContent = `~${formatSeconds(estimateMs(scene))}`; };
    updateDuration();

    const bind = (selector, key, parse = v => v) => {
      const input = li.querySelector(selector);
      input.value = scene[key] ?? "";
      input.addEventListener("input", () => {
        const value = parse(input.value);
        if (value === undefined || value === "") delete scene[key];
        else scene[key] = value;
        updateDuration();
        markDirty();
      });
    };
    bind(".scene-title", "title");
    bind(".scene-narration", "narration");
    bind(".scene-url", "url", v => v.trim() || undefined);
    bind(".scene-wait", "waitMs", v => (v === "" ? undefined : Number(v)));

    const highlights = Array.isArray(scene.highlight) ? scene.highlight.length : scene.highlight ? 1 : 0;
    li.querySelector(".scene-highlights").textContent = [
      scene.scrollTo ? `rola até ${scene.scrollTo}` : "",
      highlights ? `${highlights} realce${highlights > 1 ? "s" : ""}` : ""
    ].filter(Boolean).join(" · ");

    const move = delta => {
      const target = index + delta;
      if (target < 0 || target >= r.steps.length) return;
      [r.steps[index], r.steps[target]] = [r.steps[target], r.steps[index]];
      markDirty();
      renderRoteiro();
    };
    li.querySelector(".up").addEventListener("click", () => move(-1));
    li.querySelector(".down").addEventListener("click", () => move(1));
    li.querySelector(".up").disabled = slot !== "step" || index === 0;
    li.querySelector(".down").disabled = slot !== "step" || index === r.steps.length - 1;
    li.querySelector(".remove").addEventListener("click", () => {
      if (!confirm(`Remover a cena “${scene.title || sceneKind(scene, slot)}”?`)) return;
      if (slot === "step") r.steps.splice(index, 1);
      else delete r[slot];
      markDirty();
      renderRoteiro();
    });
    return li;
  }));
}

function addScene() {
  state.roteiro.steps.push({
    title: "Nova cena",
    url: state.data.config.courseUrl || state.roteiro.course?.url || "",
    narration: "",
    waitMs: 5000
  });
  markDirty();
  renderRoteiro();
  const position = (state.roteiro.intro ? 1 : 0) + state.roteiro.steps.length - 1;
  $$("#scenes > li")[position]?.scrollIntoView({ behavior: "smooth", block: "center" });
}

async function saveRoteiro() {
  const { roteiro } = await api("PUT", "/api/roteiro", state.roteiro);
  state.roteiro = roteiro;
  markDirty(false);
  toast("Roteiro salvo.");
}

// ---------- Tarefas (inspeção e gravação) ----------

async function startRecording() {
  if (!state.roteiro) throw new Error("Gere um roteiro antes de gravar.");
  if (state.roteiroDirty) await saveRoteiro();
  $("#log").replaceChildren();
  await api("POST", "/api/record");
  showTab("record");
}

async function startInspection() {
  if (!state.data.config.courseUrl) {
    showTab("config");
    throw new Error("Informe e salve a URL do curso primeiro.");
  }
  await api("POST", "/api/inspect");
}

function jobTitle(job) {
  const kind = job.kind === "inspect" ? "Inspeção do curso" : "Gravação";
  if (job.status === "running") return `${kind}: ${PHASES[job.phase] || job.phase}`;
  if (job.status === "done") return `${kind} concluída`;
  if (job.status === "cancelled") return `${kind} cancelada`;
  return `${kind} falhou`;
}

function renderJob(previous) {
  const job = state.job;
  const running = job?.status === "running";
  const bar = $("#jobbar");
  bar.hidden = !running;
  $("#btn-inspect").disabled = running;
  $("#btn-inspect-again").disabled = running;
  $("#btn-record").disabled = running;
  $("#btn-generate").disabled = running || !state.data.inspected;

  if (job) {
    bar.className = `jobbar${job.waiting ? " waiting" : ""}`;
    $("#job-title").textContent = jobTitle(job);
    $("#job-message").textContent = job.waiting
      ? "Faça login no Moodle na janela do Chrome, deixe a página do curso aberta e clique em continuar."
      : job.message || "";
    $("#btn-continue").hidden = !job.waiting;
    $("#job-spinner").hidden = job.waiting;
  }

  // Painel de gravação.
  if (job?.kind === "record") {
    const phase = $("#rec-phase");
    phase.textContent = running ? (job.waiting ? "Aguardando login" : PHASES[job.phase] || job.phase) : jobTitle(job);
    phase.className = `badge ${running ? (job.phase === "recording" ? "live" : "warn") : job.status === "done" ? "ok" : ""}`;
    $("#rec-scene").textContent = running && job.scene ? `Cena ${job.scene.index + 1}/${job.scene.total}: ${job.scene.title}` : "";

    let value = 0;
    if (job.status === "done") value = 1;
    else if (job.phase === "recording" && job.scene) value = job.scene.index / job.scene.total;
    else if (job.progress) value = job.progress.value;
    $("#rec-progress").style.width = `${Math.round(value * 100)}%`;
  }

  // Ao terminar uma tarefa: avisa e recarrega o estado.
  if (previous?.status === "running" && job && job.status !== "running") {
    if (job.status === "done") toast(job.kind === "inspect" ? "Inspeção concluída." : "Vídeo gerado!");
    else toast(job.error || jobTitle(job), job.status === "error" ? "error" : "");
    guarded(() => reload({ keepRoteiro: true }));
    if (job.kind === "inspect" && job.status === "done") showTab("course");
  }
}

function appendLog(entry) {
  const log = $("#log");
  log.append(h("li", { class: entry.level || "" }, `${new Date(entry.at || Date.now()).toLocaleTimeString("pt-BR")}  ${entry.message}`));
  while (log.children.length > 500) log.firstElementChild.remove();
  log.scrollTop = log.scrollHeight;
}

function renderOutput() {
  const { video, srt } = state.data.output;
  $("#result").hidden = !video;
  if (!video) return;
  const el = $("#result-video");
  const src = `/output/apresentacao-moodle.mp4?v=${Math.round(video.mtime)}`;
  if (el.getAttribute("src") !== src) el.setAttribute("src", src);
  const size = (video.size / 1024 / 1024).toFixed(1);
  $("#result-info").textContent =
    `${video.path} · ${size} MB · ${new Date(video.mtime).toLocaleString("pt-BR")}${srt ? ` · legendas em ${srt.path}` : ""}`;
}

function connectEvents() {
  const events = new EventSource("/api/events");
  events.onmessage = message => {
    const event = JSON.parse(message.data);
    if (event.type === "job") {
      const previous = state.job;
      state.job = event.job ? { ...event.job, logs: undefined } : null;
      if (event.job && previous?.startedAt !== event.job.startedAt) {
        $("#log").replaceChildren();
        (event.job.logs || []).forEach(appendLog);
      }
      if (state.job && previous?.startedAt === state.job.startedAt) state.job.message ||= previous.message;
      renderJob(previous);
    } else if (event.type === "log") {
      if (state.job) state.job.message = event.message;
      $("#job-message").textContent = state.job?.waiting ? $("#job-message").textContent : event.message;
      appendLog(event);
    } else if (event.type === "preview") {
      const img = $("#rec-preview");
      img.src = `data:image/jpeg;base64,${event.data}`;
      img.hidden = false;
      $("#rec-preview-empty").hidden = true;
    }
  };
}

// ---------- Inicialização ----------

async function reload({ keepRoteiro = false } = {}) {
  const data = await api("GET", "/api/state");
  state.data = data;
  state.selection = data.selection || { options: {}, sections: {} };
  if (!(keepRoteiro && state.roteiroDirty)) {
    state.roteiro = data.roteiro;
    state.roteiroDirty = false;
  }
  fillConfig();
  renderCourse();
  renderRoteiro();
  renderOutput();
}

function bindEvents() {
  $$(".tabs button").forEach(b => b.addEventListener("click", () => showTab(b.dataset.tab)));
  $("#btn-save-config").addEventListener("click", () => guarded(saveConfig));
  $("#config-form").addEventListener("submit", e => {
    e.preventDefault();
    guarded(saveConfig);
  });
  $("#btn-inspect").addEventListener("click", () => guarded(startInspection));
  $("#btn-inspect-again").addEventListener("click", () => guarded(startInspection));
  $("#btn-generate").addEventListener("click", () => guarded(generate));
  $("#btn-all").addEventListener("click", () => setAllSections(true));
  $("#btn-none").addEventListener("click", () => setAllSections(false));
  const optionInputs = { "#opt-intro": "intro", "#opt-outro": "outro", "#opt-summary": "includeSummary" };
  for (const [selector, key] of Object.entries(optionInputs)) {
    $(selector).addEventListener("change", e => {
      state.selection.options[key] = e.target.checked;
      saveSelection();
    });
  }
  $("#opt-max").addEventListener("change", e => {
    state.selection.options.maxItemsPerSection = Math.max(1, Number(e.target.value) || 8);
    saveSelection();
  });
  $("#btn-add-scene").addEventListener("click", addScene);
  $("#btn-save-roteiro").addEventListener("click", () => guarded(saveRoteiro));
  $("#btn-record").addEventListener("click", () => guarded(startRecording));
  $("#btn-continue").addEventListener("click", () => guarded(() => api("POST", "/api/continue")));
  $("#btn-cancel").addEventListener("click", () => {
    if (confirm("Cancelar a tarefa em andamento?")) guarded(() => api("POST", "/api/cancel"));
  });
  window.addEventListener("beforeunload", e => {
    if (state.roteiroDirty) e.preventDefault();
  });
}

(async () => {
  bindEvents();
  await guarded(async () => {
    await reload();
    state.job = state.data.job ? { ...state.data.job, logs: undefined } : null;
    (state.data.job?.logs || []).forEach(appendLog);
    renderJob(null);
    showTab(initialTab());
    connectEvents();
  });
})();
