const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_CONFIG = {
  chromePath: "/usr/bin/google-chrome",
  profileDir: "./.moodle-profile",
  courseUrl: "",
  outputDir: "./output",
  headless: false,
  recordInBackground: true,
  viewport: { width: 1920, height: 1080 },
  fps: 30,
  screencastQuality: 80,
  sceneDefaults: {
    waitMs: 5000,
    leadInMs: 500,
    paddingMs: 1200
  },
  tts: {
    enabled: true,
    voice: "pt-BR-AntonioNeural",
    rate: "+0%",
    pitch: "+0Hz"
  },
  subtitles: {
    enabled: true,
    overlay: true,
    embed: true,
    maxChars: 84
  },
  highlight: {
    enabled: true,
    dim: true,
    color: "#f5a623"
  }
};

const FILES = {
  config: "config.json",
  roteiro: "roteiro.json",
  inspected: "curso-inspecionado.json",
  selection: "selecao.json"
};

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Mescla recursivamente `override` sobre `base`, sem alterar nenhum dos dois. */
function deepMerge(base, override) {
  if (!isPlainObject(base) || !isPlainObject(override)) return override === undefined ? base : override;
  const result = { ...base };
  for (const [key, value] of Object.entries(override)) {
    result[key] = isPlainObject(value) && isPlainObject(base[key]) ? deepMerge(base[key], value) : value;
  }
  return result;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(path.resolve(file), "utf8"));
}

function readJsonIfExists(file, fallback = null) {
  return fs.existsSync(path.resolve(file)) ? readJson(file) : fallback;
}

function writeJson(file, data) {
  fs.writeFileSync(path.resolve(file), JSON.stringify(data, null, 2) + "\n");
}

/** Aplica os valores padrão a uma configuração parcial (inclui configs antigas). */
function withDefaults(config = {}) {
  return deepMerge(DEFAULT_CONFIG, config);
}

function loadConfig(configPath = process.argv[2] || FILES.config, roteiroPath = process.argv[3] || FILES.roteiro) {
  if (!fs.existsSync(configPath)) {
    throw new Error(`Arquivo ${configPath} não encontrado. Copie config.example.json para config.json e configure-o.`);
  }
  if (!fs.existsSync(roteiroPath)) {
    throw new Error(`Arquivo ${roteiroPath} não encontrado. Gere-o com "npm run roteiro" ou copie roteiro.example.json para roteiro.json.`);
  }

  return {
    config: withDefaults(readJson(configPath)),
    roteiro: readJson(roteiroPath)
  };
}

function loadConfigOnly(configPath = process.argv[2] || FILES.config) {
  if (!fs.existsSync(configPath)) {
    throw new Error(`Arquivo ${configPath} não encontrado. Copie config.example.json para config.json e configure-o.`);
  }
  return withDefaults(readJson(configPath));
}

module.exports = {
  DEFAULT_CONFIG,
  FILES,
  deepMerge,
  withDefaults,
  readJson,
  readJsonIfExists,
  writeJson,
  loadConfig,
  loadConfigOnly
};
