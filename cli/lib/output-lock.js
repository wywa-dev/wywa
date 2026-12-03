import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdtempSync, openSync, readSync, readdirSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { HEARTBEAT_MS, localHost, localOwner, lockOwnerScope, pidGone } from "./output-owner.js";
import { ownedPrefix } from "./output-temps.js";
import { removeTemporary, retrySharing } from "./sharing.js";

const MAX_AGE = 6 * 60 * 60_000;
const recordName = "owner.json";
const uuid = "[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}";
const runIdPattern = new RegExp("^" + uuid + "$");
const identityFilePattern = new RegExp("^identity-" + uuid + "\\.json$");
const held = new Set();

function openRecord(path, flags) {
  const stat = lstatSync(path);
  if (stat.isDirectory()) {
    const names = readdirSync(path);
    if (!names.includes(recordName) || names.some((name) => name !== recordName && !identityFilePattern.test(name))) return;
    path = join(path, recordName);
    if (!lstatSync(path).isFile()) return;
  } else if (!stat.isFile()) return;
  return openSync(path, flags | (constants.O_NOFOLLOW ?? 0));
}

function readJson(fd) {
  const buffer = Buffer.alloc(4097);
  const size = readSync(fd, buffer, 0, buffer.length, 0);
  if (size === buffer.length) return null;
  return JSON.parse(buffer.toString("utf8", 0, size));
}

function ownerIdentity({ machine, boot, namespace, firmware, bootTime }) {
  if ([machine, boot, namespace, firmware].some((value) => value !== undefined && typeof value !== "string")
    || (bootTime !== undefined && !Number.isFinite(bootTime))) return null;
  return { machine, boot, namespace, firmware, bootTime };
}

function readRecord(fd) {
  const data = readJson(fd) ?? {};
  const { pid, startedAt, host, runId } = data;
  const identity = ownerIdentity(data);
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isFinite(startedAt) || startedAt <= 0
    || startedAt > 8.64e15 || !identity || (host !== undefined && typeof host !== "string")
    || (runId !== undefined && (typeof runId !== "string" || !runIdPattern.test(runId)))) return null;
  return { pid, startedAt, host, ...identity, runId, mtimeMs: fstatSync(fd).mtimeMs };
}

const identityFile = (path, runId) => join(path, "identity-" + runId + ".json");

function readIdentity(path, runId) {
  try {
    const file = identityFile(path, runId);
    if (!lstatSync(file).isFile()) return;
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const identity = ownerIdentity(readJson(fd) ?? {});
      if (identity?.machine && identity.boot) return identity;
    } finally {
      closeSync(fd);
    }
  } catch {}
}

function readLock(path) {
  try {
    const fd = openRecord(path, constants.O_RDONLY);
    if (fd === undefined) return null;
    try {
      const record = readRecord(fd);
      return record?.runId ? { ...record, ...readIdentity(path, record.runId) } : record;
    }
    finally { closeSync(fd); }
  } catch (error) {
    return error.code === "ENOENT" && !lstatSync(path, { throwIfNoEntry: false }) ? undefined : null;
  }
}

async function stale(record, filesystemNow) {
  if (!record || held.has(record.runId)) return false;
  const heartbeatAge = filesystemNow - record.mtimeMs;
  if (heartbeatAge > MAX_AGE) return true;
  if (!record.runId || record.host !== localHost) return false;
  if (!record.machine) return record.pid === process.pid && heartbeatAge > 2 * HEARTBEAT_MS;
  if (!record.boot) return false;
  const deadPid = record.pid === process.pid || pidGone(record.pid);
  const scope = await lockOwnerScope(record, heartbeatAge, deadPid);
  return scope === "previous-boot" || (scope === "local" && deadPid);
}

const sameLock = (a, b) => a && b && a.pid === b.pid && a.startedAt === b.startedAt
  && a.host === b.host && a.runId === b.runId
  && (a.runId || (a.machine === b.machine && a.boot === b.boot && a.namespace === b.namespace
    && a.firmware === b.firmware && a.bootTime === b.bootTime));

function locked(path, owner) {
  const start = owner ? new Date(owner.startedAt).toISOString() : "unknown";
  return new Error(`the output folder is locked by ${path} (pid ${owner?.pid ?? "unknown"}, started ${start}). It is safe to delete the lock if no wywo is running for this folder.`);
}

const retiredPrefix = (lock) => `${lock}.retired-`;

function matchingLocks(path, suffix) {
  const dir = dirname(path);
  const prefix = basename(path);
  return readdirSync(dir)
    .filter((name) => name.startsWith(prefix) && suffix.test(name.slice(prefix.length)))
    .map((name) => join(dir, name));
}

const retiredLocks = (lock) => matchingLocks(retiredPrefix(lock), runIdPattern);

function refresh(path, owner) {
  try {
    const fd = openRecord(path, constants.O_RDWR);
    if (fd === undefined) return false;
    try {
      if (!sameLock(readRecord(fd), owner)) return false;
      // An ordinary write lets the filesystem set mtime from its own clock.
      const first = Buffer.alloc(1);
      if (readSync(fd, first, 0, 1, 0) === 1) writeSync(fd, first, 0, 1, 0);
      return true;
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}

function heartbeat(lock, owner) {
  try {
    if (!refresh(lock, owner)) retiredLocks(lock).some((path) => refresh(path, owner));
  } catch {}
}

function retire(lock) {
  const path = retiredPrefix(lock) + randomUUID();
  try {
    retrySharing(() => renameSync(lock, path));
    return path;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function release(lock, owner) {
  try {
    if (sameLock(readLock(lock), owner)) retire(lock);
    for (const path of retiredLocks(lock)) {
      if (sameLock(readLock(path), owner)) removeTemporary(path, { recursive: true });
    }
  } catch {}
}

async function recordIdentity(lock, owner) {
  const identity = ownerIdentity(await localOwner());
  if (!identity.machine || !identity.boot) return;
  for (const path of [lock, ...retiredLocks(lock)]) {
    if (sameLock(readLock(path), owner)) {
      writeFileSync(identityFile(path, owner.runId), JSON.stringify(identity), { flag: "wx", mode: 0o600 });
      return;
    }
  }
}

export async function lockOutput(lock) {
  const owner = { pid: process.pid, startedAt: Date.now(), host: localHost, runId: randomUUID() };
  const temp = mkdtempSync(ownedPrefix(`${lock}.new-`));
  const publish = () => retrySharing(() => {
    if (lstatSync(lock, { throwIfNoEntry: false })) return false;
    try {
      // Renaming a directory cannot replace another non-empty lock directory.
      renameSync(temp, lock);
      return true;
    } catch (error) {
      if (["EEXIST", "ENOTEMPTY"].includes(error.code) || lstatSync(lock, { throwIfNoEntry: false })) return false;
      throw error;
    }
  });
  try {
    const stagedRecord = join(temp, recordName);
    writeFileSync(stagedRecord, JSON.stringify(owner), { flag: "wx", mode: 0o600 });
    const filesystemNow = lstatSync(stagedRecord).mtimeMs;
    if (!publish()) {
      const observed = readLock(lock);
      if (observed !== undefined) {
        if (!await stale(observed, filesystemNow)) throw locked(lock, observed);
        const path = retire(lock);
        if (path) {
          const moved = readLock(path);
          if (!sameLock(moved, observed) || !await stale(moved, filesystemNow)) throw locked(path, moved);
          removeTemporary(path, { recursive: true });
        }
      }
      if (!publish()) throw locked(lock, readLock(lock));
    }
    try {
      // A delayed reclaimer can move a replacement. Its owner still holds the folder
      // through the moved record, which remains in place until that owner exits.
      for (const path of retiredLocks(lock)) {
        const record = readLock(path);
        if (record === undefined || sameLock(record, owner)) continue;
        if (!await stale(record, filesystemNow)) throw locked(path, record);
        removeTemporary(path, { recursive: true });
      }
    } catch (error) {
      release(lock, owner);
      throw error;
    }
    held.add(owner.runId);
    // The reading page can open before platform probes run. The run ID keeps their result with this lock.
    setImmediate(() => { recordIdentity(lock, owner).catch(() => {}); });
    const timer = setInterval(() => heartbeat(lock, owner), HEARTBEAT_MS).unref();
    process.once("exit", () => {
      clearInterval(timer);
      release(lock, owner);
      held.delete(owner.runId);
    });
  } finally {
    removeTemporary(temp, { recursive: true });
  }
}
