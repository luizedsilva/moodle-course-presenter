const puppeteer = require("puppeteer-core");
const path = require("node:path");

async function launchBrowser(config, { headless = Boolean(config.headless), userDataDir } = {}) {
  return puppeteer.launch({
    executablePath: config.chromePath,
    headless,
    userDataDir: path.resolve(userDataDir || config.profileDir || "./.moodle-profile"),
    defaultViewport: config.viewport || { width: 1920, height: 1080 },
    args: [
      "--no-first-run",
      "--no-default-browser-check",
      "--autoplay-policy=no-user-gesture-required",
      // Reduz a pausa de páginas quando a janela fica atrás de outras.
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding"
    ]
  });
}

/**
 * Copia a sessão (cookies e identificação do navegador) de uma página para outra,
 * para gravar num Chrome sem janela depois do login feito na janela visível.
 */
async function copySession(fromPage, toPage) {
  const from = await fromPage.createCDPSession();
  const { cookies } = await from.send("Network.getAllCookies");
  await from.detach().catch(() => {});

  const to = await toPage.createCDPSession();
  await to.send("Network.setCookies", {
    // Cookies de sessão (como o MoodleSession) vêm com expires = -1: sem data, continuam de sessão.
    cookies: cookies.map(({ size, session, expires, partitionKeyOpaque, ...cookie }) =>
      session || !(expires > 0) ? cookie : { ...cookie, expires })
  });
  await to.detach().catch(() => {});

  // Mesmo User-Agent da janela visível (o padrão do modo sem janela contém "HeadlessChrome").
  const userAgent = await fromPage.browser().userAgent();
  await toPage.setUserAgent(userAgent);
  return cookies.length;
}

function isLoginPage(url) {
  return /\/login\//.test(url);
}

/** Remove o fragmento (#...) para comparar se duas URLs são a mesma página. */
function samePage(a, b) {
  if (!a || !b) return false;
  return a.split("#")[0] === b.split("#")[0];
}

module.exports = { launchBrowser, copySession, isLoginPage, samePage };
