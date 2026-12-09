import { spawnSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { hostname, userInfo } from "node:os";
import { stripVTControlCharacters } from "node:util";
import { which } from "./proc.js";

const MAC_TAILSCALE = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

/** Strips ANSI/VT escape sequences and all control characters from untrusted peer labels. */
export function sanitizePeerField(raw) {
  if (typeof raw !== "string") return "";
  const stripped = stripVTControlCharacters(raw);
  // Also strip OSC sequences (e.g. ESC ] ... BEL/ST) if any survived, plus all C0/C1 controls.
  return stripped
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .split(/[\r\n]/)[0]
    .replace(/[\x00-\x1f\x7f-\x9f]/g, "")
    .trim();
}

/** True for Tailscale's CGNAT IPv4 range or Tailscale ULA IPv6 (fd7a:115c:a1e0::/48). */
export function isTailnetIp(raw) {
  if (typeof raw !== "string") return false;
  let ip = raw.trim().replace(/^\[|\]$/g, "").split("%")[0];
  if (ip.toLowerCase().startsWith("::ffff:")) ip = ip.slice(7);
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const octets = v4.slice(1).map(Number);
    if (octets.some((o) => o < 0 || o > 255)) return false;
    return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127;
  }
  const low = ip.toLowerCase();
  return low.startsWith("fd7a:115c:a1e0:") && /^[0-9a-f:]+$/.test(low);
}

/** Parses `SSH_CONNECTION` ("clientIp clientPort serverIp serverPort") or `SSH_CLIENT`. */
export function parseSshConnection(env = process.env) {
  if (typeof env.SSH_CONNECTION === "string" && env.SSH_CONNECTION.trim()) {
    const parts = env.SSH_CONNECTION.trim().split(/\s+/);
    if (parts.length >= 4) {
      const serverPort = Number(parts[3]);
      return {
        clientIp: parts[0],
        serverIp: parts[2],
        serverPort: Number.isInteger(serverPort) && serverPort > 0 && serverPort <= 65535 ? serverPort : 22,
      };
    }
  }
  if (typeof env.SSH_CLIENT === "string" && env.SSH_CLIENT.trim()) {
    const parts = env.SSH_CLIENT.trim().split(/\s+/);
    if (parts.length >= 3) {
      const serverPort = Number(parts[2]);
      return {
        clientIp: parts[0],
        serverIp: null,
        serverPort: Number.isInteger(serverPort) && serverPort > 0 && serverPort <= 65535 ? serverPort : 22,
      };
    }
  }
  return null;
}

export function sshFromTailnet(env = process.env) {
  const conn = parseSshConnection(env);
  return Boolean(conn?.clientIp && isTailnetIp(conn.clientIp));
}

export function isCodespacesOrRemote(env = process.env) {
  return (
    env.CODESPACES === "true" ||
    Boolean(env.REMOTE_CONTAINERS || env.DEVCONTAINER || env.VSCODE_REMOTE_CONTAINERS_SESSION)
  );
}

export function hasAutoPortForward(env = process.env) {
  return isCodespacesOrRemote(env) || Boolean(env.VSCODE_IPC_HOOK_CLI);
}

/** Builds the exact `ssh -N -L ...` tunnel command from `SSH_CONNECTION` and host/user info. */
export function sshTunnelCommand({ port, env = process.env, user, host } = {}) {
  const conn = parseSshConnection(env);
  let u = user || env.USER || env.LOGNAME;
  if (!u) {
    try { u = userInfo().username; } catch { u = "user"; }
  }
  let h = host;
  if (!h) {
    const localHost = hostname();
    h = (localHost && localHost !== "localhost" ? localHost : null) || conn?.serverIp || "host";
  }
  const p = conn?.serverPort && conn.serverPort !== 22 ? ` -p ${conn.serverPort}` : "";
  return `ssh -N${p} -L ${port}:127.0.0.1:${port} ${u}@${h}`;
}

export function findTailscaleBin(env = process.env) {
  if (env.WYWO_TAILSCALE_BIN === "off" || env.WYWO_TAILSCALE_BIN === "none") return null;
  if (env.WYWO_TAILSCALE_BIN) return env.WYWO_TAILSCALE_BIN;
  const onPath = which("tailscale", env.PATH ?? "");
  if (onPath) return onPath;
  if (process.platform === "darwin") {
    try {
      accessSync(MAC_TAILSCALE, constants.X_OK);
      return MAC_TAILSCALE;
    } catch {}
  }
  return null;
}

function cleanDnsName(raw) {
  const cleaned = sanitizePeerField(raw).replace(/\.$/, "");
  return cleaned || null;
}

/**
 * Queries the local Tailscale daemon read-only (`status --json` / `ip -4`).
 * Never runs `tailscale serve` or `tailscale funnel`.
 */
export function detectTailscale({ env = process.env, exec = spawnSync } = {}) {
  const bin = findTailscaleBin(env);
  if (!bin) return null;

  let ip = null;
  let dnsName = null;
  let hostName = null;
  const peers = [];

  const st = exec(bin, ["status", "--json"], { encoding: "utf8", timeout: 3000, windowsHide: true });
  if (st.status === 0 && st.stdout) {
    try {
      const data = JSON.parse(st.stdout);
      if (data.BackendState && data.BackendState !== "Running") return null;
      const self = data.Self ?? {};
      const ips = Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs.filter(isTailnetIp) : [];
      ip = ips.find((x) => !x.includes(":")) ?? ips[0] ?? null;
      dnsName = cleanDnsName(self.DNSName);
      hostName = sanitizePeerField(self.HostName) || null;
      if (data.Peer && typeof data.Peer === "object") {
        for (const peer of Object.values(data.Peer)) {
          if (!peer || typeof peer !== "object") continue;
          const pIps = Array.isArray(peer.TailscaleIPs) ? peer.TailscaleIPs.filter(isTailnetIp) : [];
          const pDns = cleanDnsName(peer.DNSName);
          const pHost = sanitizePeerField(peer.HostName);
          if (!pHost && !pDns && !pIps.length) continue;
          peers.push({
            hostName: pHost || pDns || pIps[0],
            dnsName: pDns,
            ips: pIps,
            os: sanitizePeerField(peer.OS),
            online: Boolean(peer.Online),
          });
        }
        peers.sort((a, b) => Number(b.online) - Number(a.online) || a.hostName.localeCompare(b.hostName));
      }
    } catch {}
  }

  if (!ip) {
    const ipRes = exec(bin, ["ip", "-4"], { encoding: "utf8", timeout: 3000, windowsHide: true });
    if (ipRes.status === 0 && ipRes.stdout) {
      const candidate = ipRes.stdout.trim().split(/\s+/)[0];
      if (isTailnetIp(candidate)) ip = candidate;
    }
  }

  if (!ip) return null;
  return { ip, dnsName, hostName, peers };
}
