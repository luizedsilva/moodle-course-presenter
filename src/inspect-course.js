const { loadConfigOnly, writeJson, FILES } = require("./config");
const { runInspection } = require("./inspector");
const { printEvent, cancelOnSigint, promptEnter } = require("./cli-events");

(async () => {
  const config = loadConfigOnly();
  const cancellation = cancelOnSigint();
  const data = await runInspection({
    config,
    signal: cancellation.controller.signal,
    onEvent: printEvent,
    waitForReady: promptEnter("Pressione ENTER quando a página do curso estiver aberta...", cancellation)
  });
  writeJson(FILES.inspected, data);
  console.log(`Resultado salvo em ${FILES.inspected}`);
  console.log('Próximo passo: "npm run roteiro" para gerar o roteiro automaticamente.');
})().catch(err => {
  console.error("\nErro:", err.name === "AbortError" ? "Operação cancelada." : err.message);
  process.exit(1);
});
