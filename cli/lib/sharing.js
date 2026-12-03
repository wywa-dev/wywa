import { rmSync } from "node:fs";

const wait = new Int32Array(new SharedArrayBuffer(4));
export const sharingViolation = (error) => process.platform === "win32" && ["EPERM", "EACCES", "EBUSY"].includes(error.code);

export function retrySharing(operation, retries = 10, removingDirectory = false) {
  for (let attempt = 0; ; attempt++) {
    try {
      return operation(attempt);
    } catch (error) {
      const notEmpty = removingDirectory && process.platform === "win32" && error.code === "ENOTEMPTY";
      if (attempt === retries || (!sharingViolation(error) && !notEmpty)) throw error;
    }
    Atomics.wait(wait, 0, 0, 20);
  }
}

export function removeTemporary(path, options) {
  try {
    retrySharing(() => rmSync(path, { ...options, force: true }), 10, options?.recursive);
    return true;
  } catch {
    return false;
  }
}
