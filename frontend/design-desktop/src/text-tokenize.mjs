// Shared offline Latin + CJK bigram tokenizer used by local Design Memory and Knowledge hosts.
export function tokenizeTextTerms(text, { includeCjkUnigrams = false } = {}) {
  const lower = String(text || '').toLowerCase()
  const latin = lower.match(/[a-z0-9_#.-]{2,}/g) || []
  const out = [...latin]
  // Bigrams must stay inside one CJK run: collapsing every CJK character in
  // the text joins words across spaces/punctuation ("圆角 字号" → "角字").
  const runs = lower.match(/[\u4e00-\u9fff]+/g) || []
  for (const run of runs) {
    const chars = [...run]
    if (includeCjkUnigrams || chars.length === 1) for (const ch of chars) out.push(ch)
    for (let i = 0; i + 1 < chars.length; i += 1) out.push(chars[i] + chars[i + 1])
  }
  return out
}
