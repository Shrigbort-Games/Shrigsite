// Copy-to-clipboard for the studio's email, in place of mailto links.
// [data-copy="text"]  a button that copies its text and flashes a tick.
// [data-reveal="id"]  a button that swaps itself for the element #id.

const TICK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 3h2v2h-1v2h-1v2h-1v2h-1v2H9v1H7v-1H6v-1H5v-1H4V9H2V7h2v1h1v1h1v1h1v1h1v-1h1V8h1V6h1V4h1z"/></svg>';

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers, or a page not served over https: select and copy.
    const area = Object.assign(document.createElement("textarea"), { value: text });
    area.setAttribute("readonly", "");
    area.style.cssText = "position:fixed;opacity:0;pointer-events:none";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}

for (const btn of document.querySelectorAll("[data-copy]")) {
  const icon = btn.innerHTML;
  const label = btn.getAttribute("aria-label");
  let timer;
  btn.addEventListener("click", async () => {
    if (!(await copyText(btn.dataset.copy))) return;
    btn.innerHTML = TICK;
    btn.classList.add("copied");
    btn.setAttribute("aria-label", "Copied");
    btn.title = "Copied!";
    clearTimeout(timer);
    timer = setTimeout(() => {
      btn.innerHTML = icon;
      btn.classList.remove("copied");
      btn.setAttribute("aria-label", label);
      btn.title = label;
    }, 1600);
  });
}

for (const btn of document.querySelectorAll("[data-reveal]")) {
  btn.addEventListener("click", () => {
    const target = document.getElementById(btn.dataset.reveal);
    btn.hidden = true;
    target.hidden = false;
    target.querySelector("button, [tabindex]")?.focus();
  });
}
