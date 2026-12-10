const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function run(command, args, { capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: capture ? ["ignore", "pipe", "pipe"] : ["ignore", "ignore", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", chunk => { stdout += chunk; });
    child.stderr?.on("data", chunk => { stderr += chunk; });
    child.on("error", err => {
      reject(err.code === "ENOENT" ? new Error(`${command} não encontrado no PATH`) : err);
    });
    child.on("close", code => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`${command} terminou com código ${code}: ${stderr.trim().split("\n").pop() || ""}`));
    });
  });
}

/** Gera um MP3 com o Edge TTS. Requer: pip install edge-tts */
async function synthesize(text, outputFile, settings = {}) {
  if (!text || !text.trim()) return false;

  const args = ["--text", text, "--write-media", outputFile];
  if (settings.voice) args.push("--voice", settings.voice);
  if (settings.rate) args.push(`--rate=${settings.rate}`);
  if (settings.pitch) args.push(`--pitch=${settings.pitch}`);

  await run("edge-tts", args);
  return fs.existsSync(outputFile);
}

/**
 * Gera (ou reaproveita do cache) a narração de um texto.
 * O nome do arquivo depende do texto e da voz, então só o que mudou é refeito.
 */
async function synthesizeCached(text, audioDir, settings = {}) {
  fs.mkdirSync(audioDir, { recursive: true });
  const hash = crypto
    .createHash("sha1")
    .update(JSON.stringify([text, settings.voice, settings.rate, settings.pitch]))
    .digest("hex")
    .slice(0, 16);
  const file = path.join(audioDir, `${hash}.mp3`);
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return { file, cached: true };

  const partial = `${file}.part.mp3`;
  await synthesize(text, partial, settings);
  fs.renameSync(partial, file);
  return { file, cached: false };
}

/** Duração de um arquivo de mídia em milissegundos (via ffprobe). */
async function probeDurationMs(file) {
  const out = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { capture: true });
  const seconds = parseFloat(out.trim());
  if (!Number.isFinite(seconds)) throw new Error(`Não foi possível medir a duração de ${file}`);
  return Math.round(seconds * 1000);
}

/** Lista as vozes do Edge TTS (nome e gênero). */
async function listVoices() {
  const out = await run("edge-tts", ["--list-voices"], { capture: true });
  return out
    .split("\n")
    .map(line => line.trim().split(/\s{2,}/))
    .filter(cols => /^[a-z]{2,3}-[A-Z]{2}/.test(cols[0] || ""))
    .map(([name, gender]) => ({ name, gender }));
}

module.exports = { synthesize, synthesizeCached, probeDurationMs, listVoices, run };
