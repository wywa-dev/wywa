import { dirname } from "node:path";
import { launch, run, which } from "./proc.js";

/** Puts a PNG on the clipboard as an image. Returns the tool used, or null when there is none. */
export async function copyImage(png) {
  const tries = [];
  if (process.platform === "darwin") {
    tries.push(["osascript", ["-e", `set the clipboard to (read (POSIX file ${JSON.stringify(png)}) as «class PNGf»)`]]);
  } else if (process.platform === "win32") {
    const ps = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; [System.Windows.Forms.Clipboard]::SetImage([System.Drawing.Image]::FromFile('${png.replace(/'/g, "''")}'))`;
    tries.push(["powershell", ["-NoProfile", "-STA", "-Command", ps]]);
  } else {
    if (process.env.WAYLAND_DISPLAY) tries.push(["sh", ["-c", 'exec wl-copy --type image/png < "$0"', png], "wl-copy"]);
    if (process.env.DISPLAY) tries.push(["xclip", ["-selection", "clipboard", "-t", "image/png", "-i", png]]);
  }
  for (const [cmd, args, tool = cmd] of tries) {
    if (!which(tool)) continue;
    if ((await run(cmd, args, { timeout: 1200 })).code === 0) return tool;
  }
  return null;
}

/** Shows a file selected in Finder or Explorer, or its folder in the Linux file manager. */
export function reveal(file) {
  if (process.platform === "darwin") return launch("open", ["-R", file]);
  if (process.platform === "win32") return launch("explorer", [`/select,${file}`]).then(() => true);
  return launch("xdg-open", [dirname(file)]);
}

export function openUrl(url) {
  if (process.platform === "darwin") return launch("open", [url]);
  if (process.platform === "win32") return launch("rundll32", ["url.dll,FileProtocolHandler", url]);
  return launch("xdg-open", [url]);
}
