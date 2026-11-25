export type InputLanguage = "et" | "en";

// Only a fallback for exact phrase rules/legacy providers that return no language.
// Normal AI decisions classify the original input in the same structured response.
export function fallbackInputLanguage(text: string): InputLanguage {
  const words = text.toLocaleLowerCase().match(/\p{L}+/gu) ?? [];
  const et = new Set([
    "tere",
    "palun",
    "pane",
    "tuli",
    "põlema",
    "kustuta",
    "mis",
    "on",
    "toas",
    "kui",
    "soe",
    "temperatuur",
    "õhuniiskus",
    "ilm",
    "homme",
    "täna",
    "eesti",
    "pealinn",
    "kas",
    "ja",
    "ma",
    "lähen",
    "magama",
    "aitäh",
  ]);
  const en = new Set([
    "hello",
    "hi",
    "please",
    "turn",
    "the",
    "light",
    "lights",
    "what",
    "is",
    "are",
    "how",
    "temperature",
    "humidity",
    "weather",
    "tomorrow",
    "today",
    "capital",
    "and",
    "i",
    "sleep",
    "thanks",
  ]);
  const score = (dictionary: Set<string>) =>
    words.reduce((n, word) => n + Number(dictionary.has(word)), 0);
  return score(en) > score(et) ? "en" : "et";
}
