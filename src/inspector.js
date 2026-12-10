/**
 * Extrai a estrutura do curso (seções e atividades).
 *
 * Funciona com a marcação dos formatos padrão do Moodle 3.x a 5.x (tópicos,
 * semanal) e com formatos em que o conteúdo da seção fica em outra página,
 * como "Tiles" e "uma seção por página": nesses casos cada seção vazia na
 * página principal é lida na sua própria página (course/section.php).
 * Temas muito personalizados podem exigir ajustes nos seletores abaixo.
 */

/**
 * Roda no navegador. Sem `only`, lê todas as seções da página do curso;
 * com `only = { number, sectionId }`, lê uma seção na página dela.
 */
function extractPage(only) {
  const clean = text => (text || "").replace(/\s+/g, " ").trim();
  const textOf = (root, selector) => {
    const el = selector ? root.querySelector(selector) : root;
    return el ? clean(el.innerText || el.textContent) : "";
  };
  // Primeiro título encontrado, testando os seletores em ordem de preferência e
  // ignorando etiquetas como "Oculto para estudantes" e avisos de disponibilidade.
  const NOISE = ".badge, .accesshide, .sr-only, .visually-hidden, .availabilityinfo, .section_availability";
  const titleOf = (root, selectors) => {
    for (const selector of selectors) {
      const el = root.querySelector(selector);
      if (!el) continue;
      const copy = el.cloneNode(true);
      copy.querySelectorAll(NOISE).forEach(n => n.remove());
      const text = clean(copy.textContent);
      if (text) return text;
    }
    return "";
  };

  // Seletor CSS que reencontra o elemento depois (preferindo o id do Moodle).
  const selectorFor = el => {
    if (!el || el === document.body) return null;
    if (el.id) return `#${CSS.escape(el.id)}`;
    for (const attr of ["data-id", "data-sectionid", "data-number"]) {
      const value = el.getAttribute(attr);
      if (value !== null) return `${el.tagName.toLowerCase()}[${attr}="${CSS.escape(value)}"]`;
    }
    return null;
  };

  const activitiesIn = root => {
    const els = [...root.querySelectorAll('li.activity, [data-for="cmitem"], [id^="module-"]')]
      .filter(el => /^module-\d+$/.test(el.id) || el.matches("li.activity"))
      .filter((el, i, all) => !all.some(other => other !== el && other.contains(el)));

    return els.map(el => {
      const cmid = (el.id.match(/^module-(\d+)$/) || [])[1] || el.dataset.id || null;
      const modtype = (el.className.match(/\bmodtype_(\w+)/) || [])[1] || null;
      const link = el.querySelector('a[href*="/mod/"]') || el.querySelector("a[href]");

      let name = "";
      const instance = el.querySelector(".instancename");
      if (instance) {
        const copy = instance.cloneNode(true);
        copy.querySelectorAll(".accesshide, .sr-only, .visually-hidden").forEach(n => n.remove());
        name = clean(copy.textContent);
      }
      if (!name) name = textOf(el, ".activityname") || textOf(el, ".contentwithoutlink, .activity-altcontent").slice(0, 120);

      return {
        cmid,
        modtype,
        name,
        hidden: el.classList.contains("dimmed") || Boolean(el.querySelector(".hiddenactivity, .dimmed_text")),
        url: link ? link.href : null,
        selector: selectorFor(el),
        description: textOf(el, ".contentafterlink, .activity-description, .activity-altcontent, .contentwithoutlink").slice(0, 500)
      };
    });
  };

  const sectionTitle = el => titleOf(el, [".sectionname", ".course-section-header h3", ".section-title", "h3", "h4"]);
  const isHiddenSection = el => Boolean(el) && (el.classList.contains("hidden") || el.classList.contains("tile-hidden") || el.classList.contains("dimmed"));
  const sectionSummary = el => textOf(el, ".summary, .summarytext, .course-description-item").slice(0, 800);

  // Link para a página própria da seção (blocos do formato Tiles, índice do curso etc.).
  const sectionLink = (number, sectionId) => {
    const links = [
      sectionId && `#region-main a[href*="section.php?id=${sectionId}"]`,
      `#sectionlink-${number}`,
      sectionId && `a[href*="section.php?id=${sectionId}"]`,
      `a[href*="view.php?id="][href$="section=${number}"]`
    ].filter(Boolean);
    for (const selector of links) {
      const a = document.querySelector(selector);
      if (a) return a;
    }
    return null;
  };

  const courseId = (document.body.className.match(/\bcourse-(\d+)\b/) || [])[1] || null;

  // ---------- Página de uma seção ----------
  if (only) {
    const candidates = [
      `#section-${only.number}`,
      only.sectionId && `[data-sectionid="${only.sectionId}"]`,
      only.sectionId && `[data-id="${only.sectionId}"]`
    ].filter(Boolean).map(sel => document.querySelector(sel)).filter(Boolean);
    let root = candidates.find(el => activitiesIn(el).length) || candidates.find(el => clean(el.innerText));
    if (!root) root = document.querySelector("#region-main") || document.body;

    return {
      pageUrl: location.href.split("#")[0],
      title: sectionTitle(root) || textOf(document, "#region-main h2, #region-main h3, .page-header-headings h1"),
      summary: sectionSummary(root),
      selector: selectorFor(root),
      hidden: isHiddenSection(root),
      activities: activitiesIn(root),
      text: clean(root.innerText).slice(0, 1500)
    };
  }

  // ---------- Página do curso ----------
  let sectionEls = [...document.querySelectorAll('[id^="section-"]')].filter(el => /^section-\d+$/.test(el.id));
  if (!sectionEls.length) {
    const candidates = [...document.querySelectorAll("li.section, .course-section, [data-sectionid]")];
    sectionEls = candidates.filter(el => !candidates.some(other => other !== el && other.contains(el)));
  }

  const courseName =
    textOf(document, ".page-header-headings h1") ||
    textOf(document, "#page-header h1") ||
    textOf(document, "h1") ||
    document.title;

  const sections = sectionEls.map((section, index) => {
    const numberFromId = (section.id.match(/^section-(\d+)$/) || [])[1];
    const number = Number(numberFromId ?? section.dataset.number ?? section.dataset.section ?? index);
    const sectionId = section.dataset.id || section.dataset.sectionid || null;
    const activities = activitiesIn(section);
    const link = sectionLink(number, sectionId);
    // Bloco/cartão que representa a seção na página do curso (ex.: tile do formato Tiles).
    const entry = link ? link.closest("li, .tile, .card") || link : null;

    let pageUrl = link ? link.href.split("#")[0] : null;
    if (!pageUrl && courseId && number > 0) {
      const url = new URL(location.href);
      url.hash = "";
      url.searchParams.set("section", String(number));
      pageUrl = url.href;
    }

    return {
      index,
      number,
      sectionId,
      title:
        sectionTitle(section) ||
        (entry && titleOf(entry, ["h3", "h2", "h4", ".sectionname", ".tile-text"])) ||
        (link && clean(link.getAttribute("aria-label") || link.innerText).replace(/,.*$/, "")) ||
        `Seção ${number}`,
      summary: sectionSummary(section),
      selector: selectorFor(section),
      entrySelector: entry && entry !== section ? selectorFor(entry) : null,
      hidden: isHiddenSection(section) || isHiddenSection(entry),
      sectionPageUrl: pageUrl,
      activities,
      text: clean(section.innerText).slice(0, 1500),
      links: [...section.querySelectorAll("a[href]")]
        .map(a => ({ text: clean(a.innerText), href: a.href }))
        .filter(a => a.text || a.href)
    };
  });

  sections.sort((a, b) => a.number - b.number);
  sections.forEach((s, i) => { s.index = i; });

  return {
    inspectedAt: new Date().toISOString(),
    pageTitle: document.title,
    pageUrl: location.href.split("#")[0],
    courseId,
    courseFormat: (document.body.className.match(/\bformat-([\w-]+)/) || [])[1] || null,
    courseName,
    sections
  };
}

async function inspectCourse(page) {
  return page.evaluate(extractPage, null);
}

async function inspectSectionPage(page, section) {
  return page.evaluate(extractPage, { number: section.number, sectionId: section.sectionId });
}

/**
 * Lê na própria página as seções que estão vazias na página do curso
 * (formato Tiles, "uma seção por página" etc.).
 */
async function inspectSeparatePages(page, data, { log = () => {}, signal } = {}) {
  // Seções sem atividades na página principal (vazias ou só com título e resumo).
  const pending = data.sections.filter(s => !s.activities.length && s.sectionPageUrl && s.number > 0);
  if (!pending.length) return data;

  log(`${pending.length} seções sem atividades na página principal (formato ${data.courseFormat || "do curso"}); lendo a página de cada uma...`);
  for (const [i, section] of pending.entries()) {
    if (signal?.aborted) throw new Error("Operação cancelada.");
    try {
      await page.goto(section.sectionPageUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForNetworkIdle({ idleTime: 500, timeout: 8000 }).catch(() => {});
      const result = await inspectSectionPage(page, section);
      Object.assign(section, {
        pageUrl: result.pageUrl,
        title: /^Seção \d+$/.test(section.title) && result.title ? result.title : section.title,
        summary: section.summary || result.summary,
        hidden: section.hidden || result.hidden,
        selector: result.selector,
        activities: result.activities,
        text: result.text
      });
      log(`Seção ${i + 1}/${pending.length}: ${section.title} — ${section.activities.length} ${section.activities.length === 1 ? "atividade" : "atividades"}.`);
    } catch (err) {
      log(`Não foi possível ler a seção "${section.title}": ${err.message}`, "warn");
    }
  }
  await page.goto(data.pageUrl, { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
  return data;
}

/**
 * Abre o Chrome no curso, espera a confirmação do login e inspeciona o curso.
 * waitForReady(page) resolve quando o usuário confirmar que o curso está aberto.
 */
async function runInspection({ config, waitForReady, onEvent = () => {}, signal }) {
  const { launchBrowser, isLoginPage } = require("./browser");
  const log = (message, level = "info") => onEvent({ type: "log", level, message });

  if (!config.courseUrl) throw new Error("Defina courseUrl na configuração.");
  onEvent({ type: "phase", phase: "browser" });
  log("Abrindo o Chrome...");
  const browser = await launchBrowser(config);
  const onAbort = () => browser.close().catch(() => {});
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const page = (await browser.pages())[0] || (await browser.newPage());
    await page.goto(config.courseUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
    onEvent({ type: "phase", phase: "waiting-login" });
    log("Faça login no Moodle, se necessário, abra a página do curso e confirme.");
    if (waitForReady) await waitForReady(page);
    if (signal?.aborted) throw new Error("Operação cancelada.");
    if (isLoginPage(page.url())) {
      throw new Error("O Moodle ainda está exibindo a tela de login. Faça login e execute novamente.");
    }

    onEvent({ type: "phase", phase: "inspecting" });
    await page.waitForNetworkIdle({ idleTime: 500, timeout: 8000 }).catch(() => {});
    const data = await inspectCourse(page);
    await inspectSeparatePages(page, data, { log, signal });

    const activities = data.sections.reduce((sum, s) => sum + s.activities.length, 0);
    log(`Inspeção concluída: ${data.sections.length} seções e ${activities} atividades encontradas.`);
    if (!data.sections.length) log("Nenhuma seção encontrada: confira se a página aberta é a do curso.", "warn");
    const empty = data.sections.filter(s => !s.activities.length && !s.text);
    if (empty.length) log(`${empty.length} seções ficaram sem conteúdo identificado.`, "warn");
    onEvent({ type: "phase", phase: "done" });
    return data;
  } catch (err) {
    if (signal?.aborted) throw new Error("Operação cancelada.");
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await browser.close().catch(() => {});
  }
}

module.exports = { inspectCourse, inspectSectionPage, inspectSeparatePages, runInspection };
