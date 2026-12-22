/**
 * The bridge and the store hold document bytes as base64 text. Both helpers
 * avoid one function call or one iterator step per byte, which froze the page
 * for seconds on a large file. Zotero 7 has no built-in `fromBase64`.
 */
export function fromBase64(base64: string) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++)
    bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function toBase64(bytes: Uint8Array<ArrayBufferLike>) {
  let binary = "";
  // The number of arguments of one call is limited.
  for (let index = 0; index < bytes.length; index += 32768)
    binary += String.fromCharCode.apply(
      null,
      bytes.subarray(index, index + 32768) as unknown as number[],
    );
  return btoa(binary);
}
