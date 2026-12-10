/**
 * Elementos visuais injetados na página durante a gravação:
 * faixa de título, legenda e realce (spotlight) de seções e atividades.
 * As funções passadas a page.evaluate rodam no navegador.
 */

async function installOverlay(page, options = {}) {
  await page.evaluate(opts => {
    if (window.__mcp) {
      Object.assign(window.__mcp.opts, opts);
      return;
    }

    const style = document.createElement("style");
    style.id = "__mcp_style";
    style.textContent = `
      #__mcp_title {
        position: fixed; top: 12px; right: 16px; z-index: 2147483647;
        background: rgba(20, 30, 48, .92); color: #fff;
        padding: 10px 18px; border-radius: 8px; max-width: 45vw;
        font: 600 18px/1.3 Arial, sans-serif; box-shadow: 0 2px 12px #0005;
        transition: opacity .3s;
      }
      #__mcp_caption {
        position: fixed; left: 50%; bottom: 48px; transform: translateX(-50%);
        z-index: 2147483647; max-width: min(80vw, 1200px); text-align: center;
        background: rgba(0, 0, 0, .78); color: #fff;
        padding: 10px 22px; border-radius: 8px;
        font: 500 26px/1.35 Arial, sans-serif; text-shadow: 0 1px 2px #000;
        opacity: 0; transition: opacity .2s;
        pointer-events: none;
      }
      #__mcp_caption.on { opacity: 1; }
      #__mcp_spot {
        position: fixed; z-index: 2147483646; pointer-events: none;
        border: 4px solid var(--mcp-color); border-radius: 10px;
        opacity: 0;
        transition: opacity .3s;
      }
      /* Animação só ao trocar de elemento; durante a rolagem a caixa acompanha sem atraso. */
      #__mcp_spot.moving {
        transition: top .4s ease, left .4s ease, width .4s ease, height .4s ease, opacity .3s;
      }
      #__mcp_spot.on { opacity: 1; }
      #__mcp_spot.dim { box-shadow: 0 0 0 200vmax rgba(10, 15, 25, .38); }
      #__mcp_spot span {
        position: absolute; left: -4px; bottom: 100%; margin-bottom: 6px;
        background: var(--mcp-color); color: #1b1b1b; white-space: nowrap;
        padding: 4px 10px; border-radius: 6px;
        font: 700 16px/1.3 Arial, sans-serif; max-width: 60vw;
        overflow: hidden; text-overflow: ellipsis;
      }
      #__mcp_spot span:empty { display: none; }
      #__mcp_spot.label-below span { bottom: auto; top: 100%; margin: 6px 0 0; }
    `;
    document.documentElement.appendChild(style);

    const make = id => {
      const el = document.createElement("div");
      el.id = id;
      document.documentElement.appendChild(el);
      return el;
    };
    const banner = make("__mcp_title");
    const caption = make("__mcp_caption");
    const spot = make("__mcp_spot");
    spot.appendChild(document.createElement("span"));
    banner.style.display = "none";

    const state = { target: null, opts };
    window.__mcp = state;

    // Acompanha a posição do elemento realçado (rolagem, animações, redimensionamento).
    const follow = () => {
      if (state.target && state.target.isConnected) {
        const r = state.target.getBoundingClientRect();
        const pad = 8;
        const top = Math.max(4, r.top - pad);
        const bottom = Math.min(window.innerHeight - 4, r.bottom + pad);
        Object.assign(spot.style, {
          top: `${top}px`,
          left: `${Math.max(4, r.left - pad)}px`,
          width: `${Math.min(window.innerWidth - 8, r.width + pad * 2)}px`,
          height: `${Math.max(0, bottom - top)}px`
        });
        spot.classList.toggle("label-below", top < 40);
      }
      requestAnimationFrame(follow);
    };
    requestAnimationFrame(follow);

    state.banner = banner;
    state.caption = caption;
    state.spot = spot;
  }, options);
}

async function showBanner(page, title) {
  await page.evaluate(text => {
    const { banner } = window.__mcp;
    banner.textContent = text;
    banner.style.display = text ? "" : "none";
  }, title || "");
}

async function setCaption(page, text) {
  await page.evaluate(value => {
    const { caption } = window.__mcp;
    if (value) caption.textContent = value;
    caption.classList.toggle("on", Boolean(value));
  }, text || "");
}

/** Abre seções recolhidas (Moodle 4.x) sem clicar em nada nem alterar preferências. */
async function expandSection(page, selector) {
  if (!selector) return;
  await page.evaluate(sel => {
    const root = document.querySelector(sel);
    if (!root) return;
    root.querySelectorAll(".collapse:not(.show)").forEach(el => el.classList.add("show"));
    root.querySelectorAll('[aria-expanded="false"]').forEach(el => {
      el.setAttribute("aria-expanded", "true");
      el.classList.remove("collapsed");
    });
  }, selector);
}

async function scrollToSelector(page, selector) {
  return page.evaluate(sel => {
    const el = document.querySelector(sel);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    // Elementos altos ficam alinhados ao topo (abaixo da barra fixa do Moodle); os demais, centralizados.
    const block = r.height > window.innerHeight * 0.7 ? "start" : "center";
    if (block === "start") {
      window.scrollTo({ top: window.scrollY + r.top - 90, behavior: "smooth" });
    } else {
      el.scrollIntoView({ block, behavior: "smooth" });
    }
    return true;
  }, selector);
}

/** Realça um elemento; retorna false se o seletor não for encontrado. */
async function highlightElement(page, selector, label) {
  return page.evaluate((sel, text) => {
    const state = window.__mcp;
    const el = document.querySelector(sel);
    if (!el) return false;
    if (state.target !== el && state.spot.classList.contains("on")) {
      state.spot.classList.add("moving");
      clearTimeout(state.movingTimer);
      state.movingTimer = setTimeout(() => state.spot.classList.remove("moving"), 450);
    }
    state.target = el;
    state.spot.style.setProperty("--mcp-color", state.opts.color || "#f5a623");
    state.spot.classList.toggle("dim", state.opts.dim !== false);
    state.spot.querySelector("span").textContent = text || "";
    state.spot.classList.add("on");
    return true;
  }, selector, label || "");
}

async function clearHighlight(page) {
  await page.evaluate(() => {
    const state = window.__mcp;
    if (!state) return;
    state.target = null;
    state.spot.classList.remove("on");
  });
}

module.exports = {
  installOverlay,
  showBanner,
  setCaption,
  expandSection,
  scrollToSelector,
  highlightElement,
  clearHighlight
};
