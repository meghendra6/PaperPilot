// Keep each CJK script run separate before matching general Unicode words.
// Otherwise a Latin identifier swallows an adjacent particle (e.g. GPU의).
export function retrievalWords(text: string, mode: "words" | "identifiers") {
  const separated = text.replace(
    /\p{Script=Han}+|\p{Script=Hiragana}+|\p{Script=Katakana}+|[가-힣]+/gu,
    " $& ",
  );
  const pattern =
    mode === "identifiers"
      ? /[\p{L}\p{N}]+(?:[-_.][\p{L}\p{N}]+)*/gu
      : /[\p{L}\p{N}]+/gu;
  return separated.match(pattern) ?? [];
}
