import { startSky, type SkyMark } from "./sky";

const marks = JSON.parse(document.getElementById("marks")!.textContent || "[]") as SkyMark[];
const stats = /[?&]stats\b/.test(location.search);
const sky = startSky({
  canvas: document.querySelector<HTMLCanvasElement>(".sky canvas")!,
  label: document.querySelector<HTMLElement>(".sky .name")!,
  text: document.querySelector<HTMLElement>(".stack")!,
  marks,
  stats,
});
if (stats) (window as unknown as { wywoSky: unknown }).wywoSky = sky;

async function copyText(t: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(t);
    return true;
  } catch {
    const a = document.createElement("textarea");
    a.value = t;
    a.setAttribute("readonly", "");
    a.className = "offscreen";
    document.body.append(a);
    a.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {}
    a.remove();
    return ok;
  }
}

for (const c of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
  let timer = 0;
  c.addEventListener("click", async () => {
    const hint = c.querySelector(".hint")!;
    const ok = await copyText(c.dataset.copy!);
    hint.textContent = ok ? "copied" : "select and copy";
    c.classList.toggle("done", ok);
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      hint.textContent = "copy";
      c.classList.remove("done");
    }, 1800);
  });
}
