/**
 * Divide a narração em trechos curtos de legenda e gera o arquivo SRT.
 */

/** Divide um texto em trechos de até `maxChars`, respeitando frases e vírgulas. */
function splitIntoChunks(text, maxChars = 84) {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];

  const sentences = clean.match(/[^.!?…]+(?:[.!?…]+|$)/g).map(s => s.trim()).filter(Boolean);
  const chunks = [];

  for (const sentence of sentences) {
    if (sentence.length <= maxChars) {
      chunks.push(sentence);
      continue;
    }
    // Frase longa: quebra em vírgulas/ponto-e-vírgula e, se preciso, em palavras.
    const pieces = sentence.split(/(?<=[,;:])\s+/);
    let current = "";
    for (const piece of pieces) {
      for (const word of piece.split(" ")) {
        const candidate = current ? `${current} ${word}` : word;
        if (candidate.length > maxChars && current) {
          chunks.push(current);
          current = word;
        } else {
          current = candidate;
        }
      }
      // Prefere encerrar o trecho numa vírgula se ele já estiver razoavelmente longo.
      if (current.length > maxChars * 0.55) {
        chunks.push(current);
        current = "";
      }
    }
    if (current) chunks.push(current);
  }
  return chunks;
}

/** Distribui os trechos ao longo do intervalo, proporcionalmente ao tamanho. */
function timeChunks(chunks, startMs, durationMs) {
  const total = chunks.reduce((sum, c) => sum + c.length, 0) || 1;
  let cursor = startMs;
  return chunks.map(text => {
    const length = (text.length / total) * durationMs;
    const cue = { start: Math.round(cursor), end: Math.round(cursor + length), text };
    cursor += length;
    return cue;
  });
}

/** Duração estimada de leitura quando não há áudio (≈ 15 caracteres por segundo). */
function estimateReadingMs(text) {
  return Math.max(2000, Math.round((text || "").length * 65));
}

function formatTimestamp(ms) {
  const value = Math.max(0, Math.round(ms));
  const h = String(Math.floor(value / 3600000)).padStart(2, "0");
  const m = String(Math.floor((value % 3600000) / 60000)).padStart(2, "0");
  const s = String(Math.floor((value % 60000) / 1000)).padStart(2, "0");
  const msPart = String(value % 1000).padStart(3, "0");
  return `${h}:${m}:${s},${msPart}`;
}

/** Quebra uma legenda longa em duas linhas equilibradas. */
function wrapLines(text, lineLength = 42) {
  if (text.length <= lineLength) return text;
  const middle = Math.floor(text.length / 2);
  let breakAt = -1;
  for (let offset = 0; offset < middle; offset++) {
    if (text[middle + offset] === " ") { breakAt = middle + offset; break; }
    if (text[middle - offset] === " ") { breakAt = middle - offset; break; }
  }
  return breakAt > 0 ? `${text.slice(0, breakAt)}\n${text.slice(breakAt + 1)}` : text;
}

function toSrt(cues) {
  return cues
    .map((cue, i) => `${i + 1}\n${formatTimestamp(cue.start)} --> ${formatTimestamp(cue.end)}\n${wrapLines(cue.text)}\n`)
    .join("\n");
}

module.exports = { splitIntoChunks, timeChunks, estimateReadingMs, formatTimestamp, toSrt };
