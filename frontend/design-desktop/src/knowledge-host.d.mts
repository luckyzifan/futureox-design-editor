export interface KnowledgeChunk {
  heading: string
  text: string
}

export interface KnowledgeDocView {
  id: string
  title: string
  tags: string[]
  enabled: boolean
  chunkCount: number
  charCount: number
  preview: string
  createdAt?: number
  updatedAt?: number
}

export interface KnowledgeStats {
  totalDocs: number
  enabledDocs: number
  totalChunks: number
  totalChars: number
}

export interface KnowledgeHit {
  docId: string
  title: string
  heading: string
  text: string
  score: number
}

export type KnowledgeHostResult<T = Record<string, never>> =
  | ({ status: 'ok' } & T)
  | { status: 'error'; code: string; message: string }

export interface DesignKnowledgeHost {
  list(): Promise<KnowledgeHostResult<{ docs: KnowledgeDocView[]; stats: KnowledgeStats }>>
  add(body: { title: string; content: string; tags?: string[] | string }): Promise<KnowledgeHostResult<{ doc: KnowledgeDocView; stats?: KnowledgeStats }>>
  update(body: { id: string; title?: string; content?: string; enabled?: boolean }): Promise<KnowledgeHostResult<{ doc: KnowledgeDocView; stats?: KnowledgeStats }>>
  remove(body: { id: string }): Promise<KnowledgeHostResult<{ stats?: KnowledgeStats }>>
  search(body: { query: string; limit?: number }): Promise<KnowledgeHostResult<{ hits: KnowledgeHit[] }>>
}

export function chunkMarkdown(title: string, content: string): KnowledgeChunk[]
export function createDesignKnowledgeHost(options?: { storePath?: string }): DesignKnowledgeHost
