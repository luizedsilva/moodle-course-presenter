const fs = require("node:fs");
const { readJson, readJsonIfExists, writeJson, FILES } = require("./config");
const { generateRoteiro } = require("./roteiro-generator");

/**
 * Uso: npm run roteiro [-- --force]
 * Lê curso-inspecionado.json (e selecao.json, se existir) e grava roteiro.json.
 */
function main() {
  const force = process.argv.includes("--force");

  if (!fs.existsSync(FILES.inspected)) {
    throw new Error(`Arquivo ${FILES.inspected} não encontrado. Execute "npm run inspect" primeiro.`);
  }
  if (fs.existsSync(FILES.roteiro) && !force) {
    throw new Error(`${FILES.roteiro} já existe. Use "npm run roteiro -- --force" para substituí-lo.`);
  }

  const inspected = readJson(FILES.inspected);
  const selection = readJsonIfExists(FILES.selection, {});
  const roteiro = generateRoteiro(inspected, selection);
  writeJson(FILES.roteiro, roteiro);

  const scenes = roteiro.steps.length + (roteiro.intro ? 1 : 0) + (roteiro.outro ? 1 : 0);
  console.log(`Roteiro gerado com ${scenes} cenas em ${FILES.roteiro}.`);
  if (fs.existsSync(FILES.selection)) console.log(`Seleção aplicada a partir de ${FILES.selection}.`);
  console.log("Revise os textos de narração antes de gravar.");
}

try {
  main();
} catch (err) {
  console.error("Erro:", err.message);
  process.exit(1);
}
