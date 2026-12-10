const readline = require("node:readline/promises");
const { stdin: input, stdout: output } = require("node:process");

/** Mostra no terminal os eventos emitidos pela inspeção e pela gravação. */
let lastProgress = "";

function printEvent(event) {
  if (event.type === "log") {
    if (lastProgress) {
      process.stdout.write("\n");
      lastProgress = "";
    }
    const out = event.level === "warn" || event.level === "error" ? console.warn : console.log;
    out(event.level === "warn" ? `Aviso: ${event.message}` : event.message);
  } else if (event.type === "progress" && event.phase === "encoding" && process.stdout.isTTY) {
    const text = `Codificação: ${Math.round(event.value * 100)}%`;
    if (text !== lastProgress) {
      process.stdout.write(`\r${text}`);
      lastProgress = text;
    }
  }
}

/** Controlador de cancelamento ligado ao Ctrl+C. */
function cancelOnSigint() {
  const controller = new AbortController();
  const cancel = () => {
    if (controller.signal.aborted) return;
    console.log("\nCancelando...");
    controller.abort();
  };
  process.on("SIGINT", cancel);
  return { controller, cancel };
}

/** Pergunta no terminal; Ctrl+C durante a pergunta também cancela. */
function promptEnter(question, { controller, cancel }) {
  return async () => {
    const rl = readline.createInterface({ input, output });
    rl.on("SIGINT", cancel);
    try {
      await rl.question(question, { signal: controller.signal });
    } finally {
      rl.close();
    }
  };
}

module.exports = { printEvent, cancelOnSigint, promptEnter };
