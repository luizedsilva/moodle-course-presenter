const fs = require("node:fs");
const path = require("node:path");
const { launchBrowser, copySession, isLoginPage, samePage } = require("./browser");
const { now, startRecording, encodeVideo, muxFinal } = require("./recorder");
const { synthesizeCached, probeDurationMs } = require("./tts");
const { splitIntoChunks, timeChunks, estimateReadingMs, toSrt } = require("./subtitles");
const overlay = require("./overlay");

class CancelledError extends Error {
  constructor() {
    super("Operação cancelada.");
    this.name = "CancelledError";
  }
}

function throwIfCancelled(signal) {
  if (signal?.aborted) throw new CancelledError();
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new CancelledError());
    const timer = setTimeout(done, Math.max(0, ms));
    function done() {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }
    function onAbort() {
      clearTimeout(timer);
      reject(new CancelledError());
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

const sleepUntil = (time, signal) => sleep(time - now(), signal);

/** Monta a lista de cenas: abertura, passos do roteiro e encerramento. */
function buildScenes(roteiro, config) {
  const courseUrl = config.courseUrl || roteiro.course?.url;
  return [
    ...(roteiro.intro ? [{ url: courseUrl, scroll: "top", waitMs: 4000, ...roteiro.intro }] : []),
    ...(roteiro.steps || []),
    ...(roteiro.outro ? [{ url: courseUrl, scroll: "top", waitMs: 4000, ...roteiro.outro }] : [])
  ];
}

function normalizeHighlights(scene) {
  const list = Array.isArray(scene.highlight) ? scene.highlight : scene.highlight ? [scene.highlight] : [];
  return list
    .map(item => (typeof item === "string" ? { selector: item } : item))
    .filter(item => item && item.selector);
}

/**
 * Instante (ms desde o início da cena) de cada realce: quando o item é citado
 * na narração. A posição do texto vira tempo na mesma proporção usada nas
 * legendas. Itens não citados são distribuídos nos intervalos restantes.
 */
function highlightTimes(highlights, narration, plan, leadInMs) {
  const text = narration.toLowerCase();
  const { narrationMs, durationMs } = plan;
  const times = new Array(highlights.length).fill(null);
  let cursor = 0;

  highlights.forEach((item, k) => {
    if (!narrationMs || !text) return;
    // "say" vem do gerador; em roteiros antigos usa o nome após "Tipo: ".
    const needle = (item.say || (item.label || "").split(": ").slice(1).join(": ") || "").toLowerCase().trim();
    if (!needle) return;
    const index = text.indexOf(needle, cursor);
    if (index < 0) return;
    cursor = index + needle.length;
    // Um pouco antes da fala, para o realce já estar no lugar quando o nome for dito.
    times[k] = Math.max(0, leadInMs + narrationMs * (index / text.length) - 350);
  });

  // O primeiro realce (normalmente a própria seção) aparece logo no início.
  if (times[0] === null) times[0] = Math.min(300, durationMs / 4);
  // Os demais sem horário ficam entre os vizinhos que têm horário.
  for (let k = 1; k < times.length; k++) {
    if (times[k] !== null) continue;
    let next = k;
    while (next < times.length && times[next] === null) next++;
    const end = next < times.length ? times[next] : durationMs - 300;
    const gap = (end - times[k - 1]) / (next - k + 1);
    for (let j = k; j < next; j++) times[j] = times[j - 1] + gap;
  }
  // Mantém a ordem crescente.
  for (let k = 1; k < times.length; k++) times[k] = Math.max(times[k], times[k - 1] + 200);
  return times;
}

/** Abre a URL da cena, esperando a página assentar (sem travar em páginas com conexões abertas). */
async function navigate(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForNetworkIdle({ idleTime: 500, timeout: 8000 }).catch(() => {});
}

/**
 * Executa a apresentação e gera o MP4.
 *
 * options:
 *  - config, roteiro
 *  - waitForReady(page): resolve quando o usuário confirmar o login
 *  - onEvent(event): log, fase, cena, progresso e prévia dos quadros
 *  - signal: AbortSignal para cancelar
 */
async function runPresentation({ config, roteiro, waitForReady, onEvent = () => {}, signal }) {
  const log = (message, level = "info") => onEvent({ type: "log", level, message });
  const phase = (name, message) => {
    onEvent({ type: "phase", phase: name, message });
    if (message) log(message);
  };

  const defaults = config.sceneDefaults || {};
  const leadInMs = defaults.leadInMs ?? 500;
  const paddingMs = defaults.paddingMs ?? 1200;
  const defaultWaitMs = defaults.waitMs ?? 5000;
  const subtitlesOn = config.subtitles?.enabled !== false;
  const highlightOn = config.highlight?.enabled !== false;

  const outputDir = path.resolve(config.outputDir || "./output");
  const framesDir = path.join(outputDir, "frames");
  const audioDir = path.join(outputDir, "audio");
  fs.mkdirSync(outputDir, { recursive: true });

  const scenes = buildScenes(roteiro, config);
  if (!scenes.length) throw new Error("O roteiro não tem cenas.");
  if (!scenes[0].url) throw new Error("Defina courseUrl em config.json ou a URL da primeira cena.");

  // 1. Narrações: geradas antes da gravação para que cada cena dure o tempo da fala.
  const audio = new Array(scenes.length).fill(null);
  if (config.tts?.enabled) {
    phase("tts", "Gerando narrações...");
    for (let i = 0; i < scenes.length; i++) {
      throwIfCancelled(signal);
      const text = scenes[i].narration?.trim();
      onEvent({ type: "progress", phase: "tts", value: i / scenes.length });
      if (!text) continue;
      try {
        const { file, cached } = await synthesizeCached(text, audioDir, config.tts);
        audio[i] = { file, durationMs: await probeDurationMs(file) };
        log(`Narração ${i + 1}/${scenes.length} ${cached ? "reaproveitada" : "criada"} (${(audio[i].durationMs / 1000).toFixed(1)} s).`);
      } catch (err) {
        log(`Não foi possível gerar a narração da cena ${i + 1}: ${err.message}`, "warn");
        if (/não encontrado/.test(err.message)) {
          log("edge-tts não está instalado; o vídeo será gerado sem áudio.", "warn");
          break;
        }
      }
    }
    onEvent({ type: "progress", phase: "tts", value: 1 });
  }

  // 2. Duração de cada cena: o maior entre waitMs e o tempo da narração.
  const plans = scenes.map((scene, i) => {
    const text = scene.narration?.trim() || "";
    const narrationMs = audio[i]?.durationMs ?? (text && subtitlesOn ? estimateReadingMs(text) : 0);
    const minMs = Number.isFinite(scene.waitMs) ? scene.waitMs : defaultWaitMs;
    const durationMs = Math.max(minMs, narrationMs ? leadInMs + narrationMs + paddingMs : 0);
    const cues = subtitlesOn && text
      ? timeChunks(splitIntoChunks(text, config.subtitles?.maxChars || 84), leadInMs, narrationMs)
      : [];
    return { scene, durationMs, narrationMs, cues, highlights: highlightOn ? normalizeHighlights(scene) : [] };
  });

  const totalMs = plans.reduce((sum, p) => sum + p.durationMs, 0);
  log(`Duração prevista: ${(totalMs / 1000).toFixed(0)} s em ${scenes.length} cenas.`);

  // 3. Navegador e login.
  throwIfCancelled(signal);
  phase("browser", "Abrindo o Chrome...");
  const browser = await launchBrowser(config);
  let recBrowser = null;
  const recProfile = path.join(outputDir, ".perfil-gravacao");
  const onAbort = () => {
    browser.close().catch(() => {});
    recBrowser?.close().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  let stopRecording = null;
  try {
    let page = (await browser.pages())[0] || (await browser.newPage());
    await navigate(page, scenes[0].url);

    phase("waiting-login", "Faça login no Moodle na janela do Chrome, se necessário, e confirme para iniciar.");
    if (waitForReady) await waitForReady(page);
    throwIfCancelled(signal);
    if (isLoginPage(page.url())) {
      throw new Error("O Moodle ainda está exibindo a tela de login. Faça login e execute novamente.");
    }

    // Grava num Chrome sem janela: uma janela minimizada não é desenhada e o
    // vídeo ficaria parado. A sessão do login é copiada para ele.
    if (config.recordInBackground !== false && !config.headless) {
      phase("browser", "Passando a sessão para a gravação em segundo plano (a janela do Chrome será fechada)...");
      fs.rmSync(recProfile, { recursive: true, force: true });
      recBrowser = await launchBrowser(config, { headless: true, userDataDir: recProfile });
      const recPage = (await recBrowser.pages())[0] || (await recBrowser.newPage());
      await copySession(page, recPage);
      await navigate(recPage, scenes[0].url);
      if (isLoginPage(recPage.url())) {
        throw new Error('Não foi possível usar a sessão na gravação em segundo plano. Defina "recordInBackground": false em config.json e não minimize a janela durante a gravação.');
      }
      await browser.close().catch(() => {});
      page = recPage;
      log("Gravando em segundo plano: acompanhe pela prévia.");
    }

    // 4. Gravação.
    fs.rmSync(framesDir, { recursive: true, force: true });
    const viewport = config.viewport || { width: 1920, height: 1080 };
    let lastPreview = 0;
    stopRecording = await startRecording(page, framesDir, {
      quality: config.screencastQuality || 80,
      maxWidth: viewport.width,
      maxHeight: viewport.height,
      onFrame: (buffer, t) => {
        if (t - lastPreview < 1000) return;
        lastPreview = t;
        onEvent({ type: "preview", data: buffer.toString("base64") });
      }
    });
    phase("recording", "Gravando...");

    const clips = [];
    const cues = [];
    const timeline = [];

    for (let i = 0; i < plans.length; i++) {
      throwIfCancelled(signal);
      const { scene, durationMs, cues: sceneCues, highlights } = plans[i];
      onEvent({ type: "scene", index: i, total: plans.length, title: scene.title || "" });
      log(`Cena ${i + 1}/${plans.length}: ${scene.title || "(sem título)"} — ${(durationMs / 1000).toFixed(1)} s`);

      if (scene.url && !samePage(page.url(), scene.url)) await navigate(page, scene.url);
      await page.bringToFront();
      await overlay.installOverlay(page, { color: config.highlight?.color, dim: config.highlight?.dim });
      await overlay.clearHighlight(page);

      if (scene.expand) await overlay.expandSection(page, scene.expand);
      if (scene.scrollTo) {
        if (!(await overlay.scrollToSelector(page, scene.scrollTo))) log(`Elemento não encontrado: ${scene.scrollTo}`, "warn");
      } else if (Number.isFinite(scene.scrollY)) {
        await page.evaluate(y => window.scrollTo({ top: y, behavior: "smooth" }), scene.scrollY);
      } else if (scene.scroll === "top") {
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
      }
      await overlay.showBanner(page, scene.title || "Apresentação do curso");

      const sceneStart = now();
      timeline.push({ index: i, title: scene.title || "", start: sceneStart, durationMs });
      if (audio[i]) clips.push({ file: audio[i].file, start: sceneStart + leadInMs });

      // Eventos da cena: trechos de legenda e realces em sequência.
      const events = [];
      for (const cue of sceneCues) {
        cues.push({ start: sceneStart + cue.start, end: sceneStart + cue.end, text: cue.text });
        if (config.subtitles?.overlay !== false) events.push({ at: cue.start, run: () => overlay.setCaption(page, cue.text) });
      }
      if (sceneCues.length && config.subtitles?.overlay !== false) {
        events.push({ at: sceneCues[sceneCues.length - 1].end, run: () => overlay.setCaption(page, "") });
      }
      if (highlights.length) {
        const times = highlightTimes(highlights, scene.narration || "", plans[i], leadInMs);
        highlights.forEach((item, k) => {
          events.push({
            at: times[k],
            run: async () => {
              if (k > 0 || !scene.scrollTo) await overlay.scrollToSelector(page, item.selector);
              if (!(await overlay.highlightElement(page, item.selector, item.label))) {
                log(`Elemento para realce não encontrado: ${item.selector}`, "warn");
              }
            }
          });
        });
      }
      events.sort((a, b) => a.at - b.at);

      for (const event of events) {
        await sleepUntil(sceneStart + event.at, signal);
        await event.run().catch(err => log(`Falha no efeito visual: ${err.message}`, "warn"));
      }
      await sleepUntil(sceneStart + durationMs, signal);
      await overlay.setCaption(page, "").catch(() => {});
      await overlay.clearHighlight(page).catch(() => {});
    }

    const recording = await stopRecording();
    stopRecording = null;
    const videoStart = recording.frames[0]?.t ?? 0;
    log(`Captura concluída: ${recording.frames.length} quadros.`);
    await browser.close().catch(() => {});
    await recBrowser?.close().catch(() => {});

    // 5. Codificação, narração sincronizada e legendas.
    phase("encoding", "Codificando o vídeo...");
    const finalFile = path.join(outputDir, "apresentacao-moodle.mp4");
    const videoOnly = path.join(outputDir, ".video-sem-audio.mp4");
    const videoMs = await encodeVideo(recording, videoOnly, {
      fps: config.fps || 30,
      width: viewport.width,
      height: viewport.height,
      onProgress: value => onEvent({ type: "progress", phase: "encoding", value: value * 0.8 })
    });

    const relative = t => Math.max(0, t - videoStart);
    let srtFile = null;
    if (cues.length) {
      srtFile = path.join(outputDir, "apresentacao-moodle.srt");
      fs.writeFileSync(srtFile, toSrt(cues.map(c => ({ ...c, start: relative(c.start), end: relative(c.end) }))));
      log(`Legendas salvas em ${srtFile}`);
    }

    const embedSubtitles = srtFile && config.subtitles?.embed !== false;
    if (clips.length || embedSubtitles) {
      phase("mixing", "Sincronizando narração e legendas...");
      await muxFinal(
        videoOnly,
        clips.map(c => ({ file: c.file, offsetMs: relative(c.start) })),
        embedSubtitles ? srtFile : null,
        finalFile,
        { durationMs: videoMs, onProgress: value => onEvent({ type: "progress", phase: "encoding", value: 0.8 + value * 0.2 }) }
      );
      fs.rmSync(videoOnly, { force: true });
    } else {
      fs.renameSync(videoOnly, finalFile);
    }

    fs.writeFileSync(
      path.join(outputDir, "cenas.json"),
      JSON.stringify(timeline.map(s => ({ ...s, start: relative(s.start) })), null, 2) + "\n"
    );
    fs.rmSync(framesDir, { recursive: true, force: true });

    const result = { videoFile: finalFile, srtFile, durationMs: videoMs, scenes: plans.length, narrations: clips.length };
    onEvent({ type: "progress", phase: "encoding", value: 1 });
    phase("done", `Vídeo gerado: ${finalFile} (${(videoMs / 1000).toFixed(0)} s)`);
    onEvent({ type: "done", ...result });
    return result;
  } catch (err) {
    if (signal?.aborted) throw new CancelledError();
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (stopRecording) await stopRecording().catch(() => {});
    await browser.close().catch(() => {});
    await recBrowser?.close().catch(() => {});
    fs.rmSync(recProfile, { recursive: true, force: true });
  }
}

module.exports = { runPresentation, buildScenes, highlightTimes, CancelledError, sleep };
