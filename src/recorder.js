const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { performance } = require("node:perf_hooks");

/** Relógio monotônico (ms) usado para quadros e cenas. */
const now = () => performance.now();

/**
 * Grava quadros do Chrome via Chrome DevTools Protocol (screencast).
 * O Chrome só envia quadros quando a tela muda, então cada quadro guarda
 * o instante em que chegou; na codificação cada um dura até o próximo.
 */
async function startRecording(page, framesDir, { quality = 80, maxWidth = 1920, maxHeight = 1080, onFrame } = {}) {
  fs.mkdirSync(framesDir, { recursive: true });
  const cdp = await page.createCDPSession();
  const frames = [];
  let acceptingFrames = true;
  let stopped = false;
  let queue = Promise.resolve();

  cdp.on("Page.screencastFrame", event => {
    if (!acceptingFrames) return;
    const t = now();
    const file = path.join(framesDir, `frame-${String(frames.length).padStart(8, "0")}.jpg`);
    const buffer = Buffer.from(event.data, "base64");
    frames.push({ file, t });
    queue = queue
      .then(async () => {
        fs.writeFileSync(file, buffer);
        if (onFrame) onFrame(buffer, t);
        await cdp.send("Page.screencastFrameAck", { sessionId: event.sessionId });
      })
      .catch(err => {
        if (acceptingFrames) console.error("Falha ao salvar quadro:", err.message);
      });
  });

  await cdp.send("Page.startScreencast", { format: "jpeg", quality, maxWidth, maxHeight, everyNthFrame: 1 });

  return async function stopRecording() {
    if (stopped) return null;
    stopped = true;
    const endTime = now();
    acceptingFrames = false;
    await cdp.send("Page.stopScreencast").catch(() => {});
    await queue;
    await cdp.detach().catch(() => {});
    return { frames, endTime };
  };
}

function run(command, args, { onStderr } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"] });
    let tail = "";
    child.stderr.on("data", chunk => {
      const text = chunk.toString();
      tail = (tail + text).slice(-4000);
      if (onStderr) onStderr(text);
    });
    child.on("error", err => reject(err.code === "ENOENT" ? new Error(`${command} não encontrado no PATH`) : err));
    child.on("close", code => {
      if (code === 0) resolve();
      else reject(new Error(`${command} terminou com código ${code}:\n${tail.trim().split("\n").slice(-5).join("\n")}`));
    });
  });
}

/**
 * Codifica os quadros (com duração variável) em um MP4 de taxa constante.
 * O tempo 0 do vídeo corresponde ao primeiro quadro: frames[0].t.
 */
async function encodeVideo({ frames, endTime }, outputFile, { fps = 30, width = 1920, height = 1080, onProgress } = {}) {
  if (!frames.length) throw new Error("Nenhum quadro foi capturado.");

  const listFile = path.join(path.dirname(frames[0].file), "frames.ffconcat");
  const lines = ["ffconcat version 1.0"];
  frames.forEach((frame, i) => {
    const next = i + 1 < frames.length ? frames[i + 1].t : endTime;
    const seconds = Math.max(0.001, (next - frame.t) / 1000);
    lines.push(`file '${path.basename(frame.file)}'`, `duration ${seconds.toFixed(4)}`);
  });
  // O demuxer concat ignora a duração do último item; repeti-lo a preserva.
  lines.push(`file '${path.basename(frames[frames.length - 1].file)}'`);
  fs.writeFileSync(listFile, lines.join("\n") + "\n");

  const w = Math.round(width / 2) * 2;
  const h = Math.round(height / 2) * 2;
  const totalSeconds = (endTime - frames[0].t) / 1000;

  await run("ffmpeg", [
    "-y", "-hide_banner",
    // O Chrome pode mudar o tamanho dos quadros (ex.: durante a troca de página).
    // Sem esta opção o FFmpeg reinicia os filtros a cada mudança e descarta a
    // duração do quadro anterior, adiantando a imagem em relação à narração.
    "-reinit_filter", "0",
    "-f", "concat", "-safe", "0", "-i", listFile,
    "-vf", `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=white,fps=${fps},format=yuv420p`,
    "-c:v", "libx264", "-preset", "medium", "-crf", "22",
    // O último quadro aparece duas vezes na lista (exigência do concat); corta no fim real.
    "-t", totalSeconds.toFixed(3),
    "-movflags", "+faststart",
    outputFile
  ], { onStderr: progressParser(totalSeconds, onProgress) });

  return totalSeconds * 1000;
}

/**
 * Junta o vídeo com as narrações (cada uma no seu instante) e a legenda SRT.
 * clips: [{ file, offsetMs }]
 */
async function muxFinal(videoFile, clips, srtFile, outputFile, { onProgress, durationMs } = {}) {
  const args = ["-y", "-hide_banner", "-i", videoFile];
  clips.forEach(clip => args.push("-i", clip.file));
  const srtIndex = srtFile ? clips.length + 1 : -1;
  if (srtFile) args.push("-i", srtFile);

  args.push("-map", "0:v");
  if (clips.length) {
    const filters = clips.map((clip, i) => `[${i + 1}:a]aresample=48000,adelay=delays=${Math.max(0, Math.round(clip.offsetMs))}:all=1[a${i}]`);
    const inputs = clips.map((_, i) => `[a${i}]`).join("");
    filters.push(clips.length === 1
      ? `${inputs}anull[aout]`
      : `${inputs}amix=inputs=${clips.length}:duration=longest:dropout_transition=0:normalize=0[aout]`);
    args.push("-filter_complex", filters.join(";"), "-map", "[aout]", "-c:a", "aac", "-b:a", "160k");
  }
  if (srtFile) {
    args.push("-map", `${srtIndex}:s`, "-c:s", "mov_text", "-metadata:s:s:0", "language=por");
  }
  args.push("-c:v", "copy");
  if (durationMs) args.push("-t", (durationMs / 1000).toFixed(3));
  args.push("-movflags", "+faststart", outputFile);

  await run("ffmpeg", args, { onStderr: progressParser((durationMs || 0) / 1000, onProgress) });
}

/** Lê "time=00:00:12.34" da saída do FFmpeg e informa o progresso (0–1). */
function progressParser(totalSeconds, onProgress) {
  if (!onProgress || !totalSeconds) return undefined;
  return text => {
    const match = text.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
    if (!match) return;
    const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    onProgress(Math.min(1, seconds / totalSeconds));
  };
}

module.exports = { now, startRecording, encodeVideo, muxFinal };
