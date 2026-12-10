// Shared offline Latin + CJK bigram tokenizer used by local Design Memory and Knowledge hosts.
export function tokenizeTextTerms(text, { includeCjkUnigrams = false } = {}) {
  const lower = String(text || '').toLowerCase()
  const latin = lower.match(/[a-z0-9_#.-]{2,}/g) || []
  const cjk = lower.match(/[\u4e00-\u9fff]/g) || []
  const out = [...latin]
  if (includeCjkUnigrams) {
    for (const ch of cjk) out.push(ch)
  }
  for (let i = 0; i + 1 < cjk.length; i += 1) out.push(cjk[i] + cjk[i + 1])
  if (!includeCjkUnigrams && cjk.length === 1) out.push(cjk[0])
  return out
}
