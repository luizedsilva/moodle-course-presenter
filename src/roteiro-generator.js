/**
 * Gera um roteiro (roteiro.json) a partir de curso-inspecionado.json e de
 * uma seleção opcional (selecao.json ou a interface desktop).
 *
 * Formato da seleção:
 * {
 *   "options": { "intro": true, "outro": true, "includeSummary": true, "maxItemsPerSection": 8 },
 *   "sections": {
 *     "<número da seção>": {
 *       "include": true,
 *       "activities": { "<cmid>": "mention" | "scene" | "open" | "skip" }
 *     }
 *   }
 * }
 *
 * Modos de atividade:
 *  - mention: citada na narração da seção e realçada durante a cena da seção;
 *  - scene:   cena própria, realçada na página do curso;
 *  - open:    cena própria abrindo a página da atividade (apenas tipos seguros);
 *  - skip:    ignorada.
 */

const MOD_TYPES = {
  assign: ["a", "tarefa"],
  attendance: ["a", "lista de presença"],
  bigbluebuttonbn: ["a", "webconferência"],
  book: ["o", "livro"],
  chat: ["o", "chat"],
  choice: ["a", "escolha"],
  data: ["a", "base de dados"],
  feedback: ["a", "pesquisa"],
  folder: ["a", "pasta"],
  forum: ["o", "fórum"],
  glossary: ["o", "glossário"],
  h5pactivity: ["a", "atividade H5P"],
  hvp: ["o", "conteúdo interativo"],
  imscp: ["o", "pacote de conteúdo"],
  label: ["o", "texto"],
  lesson: ["a", "lição"],
  lti: ["a", "ferramenta externa"],
  page: ["a", "página"],
  qbank: ["o", "banco de questões"],
  quiz: ["o", "questionário"],
  resource: ["o", "arquivo"],
  scorm: ["o", "pacote SCORM"],
  subsection: ["a", "subseção"],
  survey: ["a", "pesquisa"],
  url: ["o", "link"],
  wiki: ["a", "wiki"],
  workshop: ["o", "laboratório de avaliação"]
};

// Tipos cuja página pode ser aberta sem baixar arquivos, sair do Moodle ou iniciar tentativas.
const OPENABLE_TYPES = new Set(["assign", "book", "choice", "data", "feedback", "folder", "forum", "glossary", "lesson", "page", "quiz", "wiki"]);

const ACTIVITY_MODES = ["mention", "scene", "open", "skip"];

const DEFAULT_OPTIONS = {
  intro: true,
  outro: true,
  includeSummary: true,
  maxItemsPerSection: 8
};

function typeInfo(modtype) {
  const [article, label] = MOD_TYPES[modtype] || ["o", "item"];
  return { article, label };
}

function typeLabel(modtype) {
  const { label } = typeInfo(modtype);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** "o questionário Diagnóstico" */
function describeActivity(activity) {
  const { article, label } = typeInfo(activity.modtype);
  if (!activity.name) return `${article} ${label}`;
  // Evita "o questionário Questionário diagnóstico".
  if (activity.name.toLowerCase().startsWith(label.toLowerCase())) return `${article} ${activity.name}`;
  return `${article} ${label} ${activity.name}`;
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function joinList(items) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} e ${items[items.length - 1]}`;
}

function endSentence(text) {
  const trimmed = text.trim();
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** Corta o texto no limite, preferindo terminar em fim de frase. */
function truncateText(text, max = 300) {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const sentenceEnd = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (sentenceEnd > max * 0.4) return cut.slice(0, sentenceEnd + 1);
  return `${cut.slice(0, cut.lastIndexOf(" ")).trim()}…`;
}

function activityKey(activity, index) {
  return activity.cmid ? String(activity.cmid) : `i${index}`;
}

// Tipos que os estudantes não veem como conteúdo do curso.
const SKIPPED_TYPES = new Set(["label", "qbank"]);

function defaultActivityMode(activity) {
  return activity.hidden || SKIPPED_TYPES.has(activity.modtype) ? "skip" : "mention";
}

function canOpen(activity) {
  return Boolean(activity.url) && OPENABLE_TYPES.has(activity.modtype);
}

/** Seleção completa com valores padrão, útil para a interface e para o CLI. */
function defaultSelection(inspected) {
  const sections = {};
  for (const section of inspected.sections || []) {
    const activities = {};
    section.activities?.forEach((activity, i) => {
      activities[activityKey(activity, i)] = defaultActivityMode(activity);
    });
    // Seções ocultas para estudantes começam desmarcadas.
    sections[String(section.number)] = { include: !section.hidden, activities };
  }
  return { options: { ...DEFAULT_OPTIONS }, sections };
}

function resolveMode(activity, index, sectionSelection) {
  let mode = sectionSelection?.activities?.[activityKey(activity, index)] ?? defaultActivityMode(activity);
  if (!ACTIVITY_MODES.includes(mode)) mode = defaultActivityMode(activity);
  if (mode === "open" && !canOpen(activity)) mode = "scene";
  if (mode === "scene" && !activity.selector) mode = "mention";
  return mode;
}

function sectionNarration(section, mentioned, options) {
  const parts = [endSentence(section.title)];
  if (options.includeSummary && section.summary) {
    parts.push(endSentence(truncateText(section.summary, 300)));
  }
  if (mentioned.length) {
    const shown = mentioned.slice(0, options.maxItemsPerSection);
    const rest = mentioned.length - shown.length;
    const noun = mentioned.length === 1 ? "item" : "itens";
    let list = joinList(shown.map(describeActivity));
    if (rest > 0) list += `, além de mais ${rest} ${rest === 1 ? "item" : "itens"}`;
    parts.push(`Nesta seção você encontra ${mentioned.length} ${noun}: ${list}.`);
  }
  return parts.join(" ");
}

function generateRoteiro(inspected, selection = {}) {
  if (!inspected || !Array.isArray(inspected.sections)) {
    throw new Error("Curso inspecionado inválido: execute a inspeção antes de gerar o roteiro.");
  }

  const options = { ...DEFAULT_OPTIONS, ...(selection.options || {}) };
  const courseUrl = inspected.pageUrl;
  const courseName = inspected.courseName || inspected.pageTitle || "Curso";
  const steps = [];
  let includedSections = 0;
  let includedItems = 0;

  for (const section of inspected.sections) {
    const sectionSelection = selection.sections?.[String(section.number)];
    if (sectionSelection && sectionSelection.include === false) continue;

    const activities = (section.activities || []).map((activity, i) => ({ activity, mode: resolveMode(activity, i, sectionSelection) }));
    const mentioned = activities.filter(a => a.mode === "mention").map(a => a.activity);
    const dedicated = activities.filter(a => a.mode === "scene" || a.mode === "open");

    // Formatos como Tiles mostram a seção em página própria.
    const sectionUrl = section.pageUrl || courseUrl;
    includedSections++;
    includedItems += mentioned.length + dedicated.length;

    const highlight = [];
    if (section.selector) highlight.push({ selector: section.selector, label: section.title });
    for (const activity of mentioned.slice(0, options.maxItemsPerSection)) {
      if (activity.selector) {
        highlight.push({ selector: activity.selector, label: `${typeLabel(activity.modtype)}: ${activity.name}`, say: describeActivity(activity) });
      }
    }

    steps.push({
      title: section.title,
      url: sectionUrl,
      scrollTo: section.selector || undefined,
      expand: section.selector || undefined,
      highlight,
      narration: sectionNarration(section, mentioned, options),
      waitMs: 4000,
      source: { section: section.number }
    });

    for (const { activity, mode } of dedicated) {
      const label = `${typeLabel(activity.modtype)}: ${activity.name}`;
      const description = activity.description ? ` ${endSentence(truncateText(activity.description, 300))}` : "";
      if (mode === "open") {
        steps.push({
          title: label,
          url: activity.url,
          scroll: "top",
          narration: `Vamos abrir ${describeActivity(activity)}.${description}`,
          waitMs: 6000,
          source: { section: section.number, cmid: activity.cmid, mode }
        });
      } else {
        steps.push({
          title: label,
          url: sectionUrl,
          scrollTo: activity.selector,
          expand: section.selector || undefined,
          highlight: [{ selector: activity.selector, label }],
          narration: `${capitalize(describeActivity(activity))}.${description}`,
          waitMs: 4000,
          source: { section: section.number, cmid: activity.cmid, mode }
        });
      }
    }
  }

  const roteiro = {
    generatedAt: new Date().toISOString(),
    course: { name: courseName, url: courseUrl },
    steps
  };

  if (options.intro) {
    const sectionsText = `${includedSections} ${includedSections === 1 ? "seção" : "seções"}`;
    const itemsText = includedItems ? `, com ${includedItems} ${includedItems === 1 ? "material ou atividade" : "materiais e atividades"}` : "";
    roteiro.intro = {
      title: "Apresentação do curso",
      narration: `Bem-vindos ao curso ${courseName}. Nesta apresentação, vamos conhecer a organização do curso: ${sectionsText}${itemsText}.`
    };
  }
  if (options.outro) {
    roteiro.outro = {
      title: "Encerramento",
      narration: "Esta foi uma visão geral do curso. Explore os materiais e acompanhe as orientações e os prazos das atividades. Bons estudos!"
    };
  }

  // Ordem das chaves mais legível no JSON salvo.
  return {
    generatedAt: roteiro.generatedAt,
    course: roteiro.course,
    ...(roteiro.intro ? { intro: roteiro.intro } : {}),
    steps: roteiro.steps,
    ...(roteiro.outro ? { outro: roteiro.outro } : {})
  };
}

module.exports = {
  MOD_TYPES,
  OPENABLE_TYPES,
  ACTIVITY_MODES,
  DEFAULT_OPTIONS,
  generateRoteiro,
  defaultSelection,
  activityKey,
  defaultActivityMode,
  canOpen,
  typeLabel,
  truncateText
};
