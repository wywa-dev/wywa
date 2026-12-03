import { createHash } from "node:crypto";
import { readFile, readlink } from "node:fs/promises";
import { hostname, uptime } from "node:os";
import { join } from "node:path";
import { debuglog } from "node:util";
import { run } from "./proc.js";

export const localHost = hostname();
export const HEARTBEAT_MS = 3 * 60_000;
const platform = process.platform;
const initialPidNamespace = "4026531836";
const bootCounter = /^0x[0-9a-f]{1,8}$/i;
const cloneToleranceMs = 10 * 60_000;
const uuid = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i;
const hash = (value) => createHash("sha256").update(value.toLowerCase()).digest("hex");
const debug = debuglog("wywo");
async function readCommand(file, args, timeout) {
  const { code, out } = await run(file, args, { timeout, stdout: "pipe", maxOutput: 128 * 1024, background: true });
  if (code !== 0) throw new Error(`probe exited with code ${code}`);
  return out;
}

async function linuxIdentity() {
  const [link, bootId] = await Promise.all([
    readlink("/proc/self/ns/pid"),
    readFile("/proc/sys/kernel/random/boot_id", "utf8"),
  ]);
  const namespace = link.match(/^pid:\[(\d+)\]$/)?.[1];
  const boot = bootId.match(uuid)?.[0];
  if (!namespace || !boot) return {};
  if (namespace !== initialPidNamespace) return { machine: hash(boot), boot: hash(boot), namespace };
  const machineId = (await readFile("/etc/machine-id", "utf8")).trim();
  if (!/^[0-9a-f]{32}$/i.test(machineId)) return {};
  return { machine: hash(machineId), boot: hash(boot), namespace };
}

async function macIdentity() {
  const [hardware, bootId] = await Promise.all([
    readCommand("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], 250),
    readCommand("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], 250),
  ]);
  const machine = hardware.split("\n").find((line) => line.includes('"IOPlatformUUID"'))?.match(uuid)?.[0];
  const boot = bootId.match(uuid)?.[0];
  return machine && boot ? { machine: hash(machine), boot: hash(boot) } : {};
}

const windowsSystem = (...parts) => join(process.env.SystemRoot ?? "C:\\Windows", "System32", ...parts);

async function windowsRegistry() {
  const reg = windowsSystem("reg.exe");
  const bootTime = Date.now() - uptime() * 1000;
  const [registry, prefetch] = await Promise.all([
    readCommand(reg, ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"], 400),
    readCommand(reg, ["query", "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters", "/v", "BootId"], 400),
  ]);
  const machineGuid = registry.match(uuid)?.[0];
  const boot = prefetch.match(/\bREG_DWORD\s+(0x[0-9a-f]+)\b/i)?.[1];
  if (!machineGuid || !boot || !bootCounter.test(boot)) return {};
  return { machine: hash(machineGuid), boot, bootTime };
}

async function windowsOwner() {
  const registry = await registryOwner();
  if (!registry.machine) return registry;
  const firmwareInfo = await readCommand(windowsSystem("WindowsPowerShell", "v1.0", "powershell.exe"), [
    "-NoProfile", "-NonInteractive", "-Command", "(Get-CimInstance Win32_ComputerSystemProduct).UUID",
  ], 2500).catch((error) => {
    debug("Windows output owner firmware probe failed: %s", error.message);
    return "";
  });
  const hardware = firmwareInfo.match(uuid)?.[0]?.toLowerCase();
  const firmware = hardware && !/^[0f-]+$/.test(hardware) ? hash(hardware) : undefined;
  debug("Windows output owner uses %s", firmware ? "MachineGuid, firmware UUID and BootId" : "MachineGuid and BootId (firmware UUID unavailable)");
  return { ...registry, firmware };
}

async function readOwner(reader) {
  const host = localHost;
  try {
    const identity = await reader?.();
    if (identity?.machine && identity.boot) return { host, ...identity };
    debug("output owner identity unavailable on %s: missing machine or boot ID", platform);
  } catch (error) {
    debug("output owner identity unavailable on %s: %s", platform, error.code ?? error.message);
  }
  return { host };
}

let identity, registry;
const registryOwner = () => registry ??= readOwner(windowsRegistry);
export function localOwner() {
  return identity ??= platform === "win32" ? windowsOwner() : readOwner({ darwin: macIdentity, linux: linuxIdentity }[platform]);
}

function windowsScope(record, local, heartbeatAge) {
  if (!bootCounter.test(record.boot) || !bootCounter.test(local.boot)) return "unknown";
  const sameFirmware = Boolean(record.firmware && local.firmware && record.firmware === local.firmware);
  if (record.firmware && local.firmware && !sameFirmware) return "foreign";
  const previous = Number(record.boot);
  const current = Number(local.boot);
  const heartbeatMissed = heartbeatAge > 2 * HEARTBEAT_MS;
  // Clones can share MachineGuid and BootId, so a fresh lock needs matching firmware before we trust its PID.
  if (previous === current) {
    const sameBootTime = Math.abs(record.bootTime - local.bootTime) <= cloneToleranceMs;
    return sameFirmware || (heartbeatMissed && sameBootTime) ? "local" : "unknown";
  }
  return sameFirmware && previous < current && heartbeatMissed ? "previous-boot" : "unknown";
}

const sameMachine = (record, local) => record.host === local.host && record.machine === local.machine && record.namespace === local.namespace;

export async function lockOwnerScope(record, heartbeatAge, deadPid) {
  if (platform !== "win32") return ownerScope(record, await localOwner(), heartbeatAge);
  const local = await registryOwner();
  const previous = Number(record.boot);
  const current = Number(local.boot);
  const firmwareCanSettle = record.firmware && sameMachine(record, local) && bootCounter.test(record.boot)
    && ((previous === current && deadPid) || (previous < current && heartbeatAge > 2 * HEARTBEAT_MS));
  return ownerScope(record, firmwareCanSettle ? await localOwner() : local, heartbeatAge);
}

export function ownerScope(record, local, heartbeatAge) {
  if (!local.machine || !local.boot || !record?.machine || !record.boot) return "unknown";
  if (!sameMachine(record, local)) return "foreign";
  if (platform === "win32") return windowsScope(record, local, heartbeatAge);
  if (record.boot === local.boot) return "local";
  if (local.namespace && local.namespace !== initialPidNamespace) return "foreign";
  // Clones can share a machine ID. Allow a minute of clock skew when comparing with this boot.
  return heartbeatAge > uptime() * 1000 + 60_000 ? "previous-boot" : "unknown";
}

export function pidGone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error.code === "ESRCH";
  }
}
