const B64URL = /^[A-Za-z0-9_-]+$/;

export const ID_LENGTH = 16;
export const TOKEN_LENGTH = 43;

function base64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomToken(byteLength) {
  const b = new Uint8Array(byteLength);
  crypto.getRandomValues(b);
  return base64url(b);
}

/** 96 random bits: a link id nobody can guess or enumerate. */
export const newId = () => randomToken(12);
/** 256 random bits. */
export const newSecret = () => randomToken(32);

export const isId = (s) => typeof s === "string" && s.length === ID_LENGTH && B64URL.test(s);
export const isSecret = (s) => typeof s === "string" && s.length === TOKEN_LENGTH && B64URL.test(s);

export async function sha256Hex(data) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(d, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function sameHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function bearer(request) {
  const h = request.headers.get("authorization") ?? "";
  const m = /^Bearer ([A-Za-z0-9_-]+)$/.exec(h);
  return m ? m[1] : null;
}
