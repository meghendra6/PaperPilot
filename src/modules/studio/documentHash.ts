import { fromBase64 } from "./base64";

/** Digest original bytes, not their JSON/base64 representation. */
export async function documentHash(
  base64: string,
  subtle: SubtleCrypto = globalThis.crypto.subtle,
) {
  const digest = await subtle.digest("SHA-256", fromBase64(base64));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
