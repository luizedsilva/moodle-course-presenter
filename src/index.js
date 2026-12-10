const { loadConfig } = require("./config");
const { runPresentation } = require("./presenter");
const { printEvent, cancelOnSigint, promptEnter } = require("./cli-events");

async function main() {
  const { config, roteiro } = loadConfig();
  const cancellation = cancelOnSigint();

  await runPresentation({
    config,
    roteiro,
    signal: cancellation.controller.signal,
    onEvent: printEvent,
    waitForReady: promptEnter("Quando estiver pronto, pressione ENTER para iniciar a apresentação...", cancellation)
  });
}

main().catch(err => {
  console.error("\nErro:", err.name === "AbortError" ? "Operação cancelada." : err.message);
  process.exit(1);
});
