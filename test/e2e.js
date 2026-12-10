/**
 * Teste de ponta a ponta com um Moodle simulado (sem login):
 * inspeção → geração do roteiro → gravação → verificação do MP4.
 *
 * Uso: npm test            (com narração, requer edge-tts e internet)
 *      npm test -- --no-tts
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { withDefaults, readJsonIfExists } = require("../src/config");
const { runInspection } = require("../src/inspector");
const { generateRoteiro, defaultSelection } = require("../src/roteiro-generator");
const { runPresentation } = require("../src/presenter");
const { run } = require("../src/tts");
const { encodeVideo } = require("../src/recorder");
const { launchBrowser, copySession } = require("../src/browser");

/** A sessão do login (cookie de sessão HttpOnly) precisa funcionar no Chrome sem janela. */
async function testCopySession(base, config, tmp) {
  const visible = await launchBrowser(config, { headless: true, userDataDir: path.join(tmp, "sess-a") });
  const background = await launchBrowser(config, { headless: true, userDataDir: path.join(tmp, "sess-b") });
  try {
    const a = await visible.newPage();
    await a.goto(`${base}/login-test/set`);
    const b = await background.newPage();
    await b.goto(`${base}/login-test/check`);
    assert.equal(await b.evaluate(() => document.body.innerText), "sem sessão", "o navegador novo começa sem sessão");
    await copySession(a, b);
    await b.goto(`${base}/login-test/check`);
    assert.equal(await b.evaluate(() => document.body.innerText), "logado", "a sessão copiada deve valer no navegador sem janela");
    assert.equal(await b.evaluate(() => navigator.userAgent), await visible.userAgent(), "o User-Agent deve ser o do navegador do login");
  } finally {
    await visible.close();
    await background.close();
  }
}

/** Quadros de tamanhos diferentes não podem encurtar o vídeo (imagem adiantada em relação ao áudio). */
async function testMixedFrameSizes(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const sizes = ["640x360", "640x372", "640x360", "320x180"];
  const frames = [];
  for (const [i, size] of sizes.entries()) {
    const file = path.join(dir, `frame-${i}.jpg`);
    await run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=0x${(i * 60).toString(16).padStart(2, "0")}3060:s=${size}`, "-frames:v", "1", file], { capture: true });
    frames.push({ file, t: i * 2000 });
  }
  const out = path.join(dir, "mixed.mp4");
  await encodeVideo({ frames, endTime: 8000 }, out, { fps: 30, width: 640, height: 360 });
  const duration = Number(await run("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "stream=duration", "-of", "csv=p=0", out], { capture: true }));
  assert.ok(Math.abs(duration - 8) < 0.1, `vídeo com quadros de tamanhos diferentes deve durar 8 s (durou ${duration} s)`);
}

const fixture = fs.readFileSync(path.join(__dirname, "fixtures", "course.html"), "utf8");
const tilesFixture = fs.readFileSync(path.join(__dirname, "fixtures", "course-tiles.html"), "utf8");

// Página de uma seção do formato Tiles (course/section.php?id=...).
const TILES_SECTIONS = {
  5001: { number: 1, title: "Livro texto", modules: [[911, "resource", "Capítulo 1"], [912, "url", "Livro on-line"]] },
  5002: { number: 2, title: "Exercícios", modules: [[921, "assign", "Lista 1"]] },
  5003: { number: 3, title: "Trabalho Final", modules: [[931, "resource", "Descrição"]] }
};
function tilesSectionPage(id) {
  const s = TILES_SECTIONS[id];
  if (!s) return null;
  const items = s.modules.map(([cmid, type, name]) =>
    `<li class="activity ${type} modtype_${type}" id="module-${cmid}" data-for="cmitem"><div class="activityname"><a href="/mod/${type}/view.php?id=${cmid}"><span class="instancename">${name}</span></a></div></li>`).join("");
  return `<!DOCTYPE html><meta charset="utf-8"><body class="format-tiles course-77"><div id="region-main"><ul><li id="section-${s.number}" class="section course-section main" data-sectionid="${id}"><h3 class="sectionname">${s.title}</h3><ul class="section">${items}</ul></li></ul></div></body>`;
}

function startServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    if (url.pathname === "/login-test/set") {
      res.setHeader("Set-Cookie", "MoodleSession=abc123; path=/; HttpOnly; SameSite=Lax");
      return res.end("ok");
    }
    if (url.pathname === "/login-test/check") {
      return res.end(/MoodleSession=abc123/.test(req.headers.cookie || "") ? "logado" : "sem sessão");
    }
    if (url.pathname === "/course/view.php") return res.end(url.searchParams.get("id") === "77" ? tilesFixture : fixture);
    if (url.pathname === "/course/section.php") {
      const page = tilesSectionPage(url.searchParams.get("id"));
      if (page) return res.end(page);
    }
    if (url.pathname === "/mod/page/view.php") {
      return res.end('<!DOCTYPE html><meta charset="utf-8"><body style="font-family:Arial;padding:80px"><h1>O que é um algoritmo</h1><p>Uma sequência finita de passos.</p></body>');
    }
    res.statusCode = 404;
    res.end("não encontrado");
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function main() {
  const useTts = !process.argv.includes("--no-tts");
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-test-"));
  const userConfig = readJsonIfExists("config.json", {});

  const config = withDefaults({
    chromePath: userConfig.chromePath || "/usr/bin/google-chrome",
    profileDir: path.join(tmp, "profile"),
    outputDir: path.join(tmp, "output"),
    courseUrl: `${base}/course/view.php?id=5`,
    headless: true,
    viewport: { width: 1280, height: 720 },
    sceneDefaults: { waitMs: 1500, leadInMs: 300, paddingMs: 500 },
    tts: { enabled: useTts }
  });
  const events = [];
  const onEvent = e => {
    if (e.type !== "preview") events.push(e);
    if (e.type === "log") console.log(`  ${e.level === "warn" ? "[aviso] " : ""}${e.message}`);
  };

  try {
    console.log("0. Codificação com quadros de tamanhos diferentes");
    await testMixedFrameSizes(path.join(tmp, "mixed"));

    console.log("0b. Cópia da sessão para a gravação em segundo plano");
    await testCopySession(base, config, tmp);

    console.log("1. Inspeção");
    const inspected = await runInspection({ config, onEvent, waitForReady: async () => {} });
    assert.equal(inspected.courseId, "5");
    assert.equal(inspected.courseName, "Introdução à Programação");
    assert.equal(inspected.sections.length, 3);
    const [geral, unidade1] = inspected.sections;
    assert.deepEqual(geral.activities.map(a => [a.cmid, a.modtype, a.name]), [
      ["11", "forum", "Avisos"],
      ["12", "resource", "Plano de ensino"]
    ]);
    assert.equal(unidade1.selector, "#section-1");
    assert.equal(unidade1.activities[0].description, "Leitura introdutória sobre algoritmos.");
    assert.equal(unidade1.activities[2].modtype, "label");

    console.log("1b. Inspeção de curso no formato Tiles");
    const tiles = await runInspection({ config: { ...config, courseUrl: `${base}/course/view.php?id=77` }, onEvent, waitForReady: async () => {} });
    assert.equal(tiles.courseFormat, "tiles");
    assert.deepEqual(tiles.sections.map(s => [s.number, s.title, s.activities.length]), [
      [0, "Apresentação", 2],
      [1, "Livro texto", 2],
      [2, "Exercícios", 1],
      [3, "Trabalho Final", 1]
    ]);
    assert.equal(tiles.sections[3].hidden, true, "seção oculta é identificada");
    assert.equal(tiles.sections[0].activities[1].hidden, true, "atividade oculta é identificada");
    const tilesSelection = defaultSelection(tiles);
    assert.equal(tilesSelection.sections["3"].include, false, "seção oculta começa desmarcada");
    assert.equal(tilesSelection.sections["0"].activities["902"], "skip", "banco de questões é ignorado");
    assert.equal(tiles.sections[1].pageUrl, `${base}/course/section.php?id=5001`);
    assert.equal(tiles.sections[1].selector, "#section-1");
    const tilesRoteiro = generateRoteiro(tiles, defaultSelection(tiles));
    assert.equal(tilesRoteiro.steps[1].url, `${base}/course/section.php?id=5001`, "a cena da seção abre a página da seção");
    assert.match(tilesRoteiro.steps[1].narration, /o arquivo Capítulo 1 e o link Livro on-line/);

    console.log("2. Geração do roteiro");
    const selection = defaultSelection(inspected);
    assert.equal(selection.sections["1"].activities["15"], "skip", "rótulos são ignorados por padrão");
    selection.sections["2"].include = false;
    selection.sections["1"].activities["13"] = "open";
    selection.sections["1"].activities["14"] = "scene";
    selection.sections["0"].activities["12"] = "open"; // arquivo: não pode ser aberto, vira "scene"
    const roteiro = generateRoteiro(inspected, selection);
    const titles = roteiro.steps.map(s => s.title);
    assert.deepEqual(titles, [
      "Geral",
      "Arquivo: Plano de ensino",
      "Unidade 1 – Algoritmos",
      "Página: O que é um algoritmo",
      "Questionário: Questionário diagnóstico"
    ]);
    assert.match(roteiro.steps[0].narration, /1 item: o fórum Avisos\./);
    assert.equal(roteiro.steps[1].url, inspected.pageUrl, "arquivo é realçado, não aberto");
    assert.equal(roteiro.steps[3].url, `${base}/mod/page/view.php?id=13`);
    assert.match(roteiro.intro.narration, /2 seções, com 4 materiais e atividades/);
    // Encurta as falas para o teste ser rápido.
    roteiro.intro.narration = "Bem-vindos ao curso de teste.";
    roteiro.outro.narration = "Bons estudos!";
    roteiro.steps[0].narration = "Seção geral, com o fórum de avisos.";

    console.log("3. Gravação");
    const result = await runPresentation({ config, roteiro, onEvent, waitForReady: async () => {} });

    console.log("4. Verificação do vídeo");
    const probe = JSON.parse(await run("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", result.videoFile], { capture: true }));
    const types = probe.streams.map(s => s.codec_type).sort();
    assert.deepEqual(types, useTts ? ["audio", "subtitle", "video"] : ["subtitle", "video"]);
    const video = probe.streams.find(s => s.codec_type === "video");
    assert.equal(video.width, 1280);
    assert.equal(video.height, 720);

    // Duração da faixa de VÍDEO: a do arquivo vem da faixa mais longa e esconderia um vídeo curto.
    const duration = Number(video.duration) * 1000;
    const scenes = JSON.parse(fs.readFileSync(path.join(config.outputDir, "cenas.json"), "utf8"));
    const last = scenes[scenes.length - 1];
    const expected = last.start + last.durationMs;
    assert.ok(Math.abs(duration - expected) < 1500, `duração do vídeo (${duration} ms) deve acompanhar as cenas (${expected} ms)`);
    assert.ok(!events.some(e => e.level === "warn" && /não encontrado/.test(e.message)), "todos os seletores devem existir");

    const srt = fs.readFileSync(result.srtFile, "utf8");
    assert.match(srt, /^1\n00:00:0\d,\d{3} --> /);
    assert.match(srt, /Bons estudos!/);

    console.log(`\nOK — vídeo de ${(duration / 1000).toFixed(1)} s com ${result.scenes} cenas e ${result.narrations} narrações.`);
    console.log(`Arquivos do teste em ${config.outputDir}`);
  } finally {
    server.close();
  }
}

main().catch(err => {
  console.error("\nFALHOU:", err.stack || err.message);
  process.exit(1);
});
