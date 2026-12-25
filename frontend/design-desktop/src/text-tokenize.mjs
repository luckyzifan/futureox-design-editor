// Shared offline Latin + CJK bigram tokenizer used by local Design Memory and Knowledge hosts.
export function tokenizeTextTerms(text, { includeCjkUnigrams = false } = {}) {
  const lower = String(text || '').toLowerCase()
  const latin = lower.match(/[a-z0-9_#.-]{2,}/g) || []
  const out = [...latin]
  // Bigrams must stay inside one CJK run: collapsing every CJK character in
  // the text joins words across spaces/punctuation into false cross-word bigrams.
  const runs = lower.match(/[\u4e00-\u9fff]+/g) || []
  for (const run of runs) {
    // The regex range is entirely BMP, so UTF-16 code units match code points.
    const length = run.length
    if (includeCjkUnigrams || length === 1) for (let i = 0; i < length; i += 1) out.push(run[i])
    for (let i = 0; i + 1 < length; i += 1) out.push(run[i] + run[i + 1])
  }
  return out
}
