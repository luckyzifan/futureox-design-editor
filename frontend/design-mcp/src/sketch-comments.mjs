import { isRecord } from './framing.mjs'
import { protectedPageIds, validArchivedComponents } from './protected-pages.mjs'

const readName = 'get_comments'
const saveName = 'save_comment'
const editName = 'edit_comment'
const deleteName = 'delete_comment'
const format = 'futureox.sketch-local.comments.v1'
const limits = { scan: 2000, page: 100, outputBytes: 48 * 1024, text: 10000, messageText: 10000 }
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 512 &&
  !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value) &&
  !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value)
const counter = value => Number.isSafeInteger(value) && value >= 0
const finite = value => typeof value === 'number' && Number.isFinite(value)
const failure = (method, code, message) => ({ ok: false, method, error: { code, message } })
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const mutating = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }
const guards = {
  targetDocumentID: { type: 'string', minLength: 1, maxLength: 512 },
  expectedSession: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  expectedRevision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
}
const idProperties = {
  annotationID: { type: 'string', minLength: 1, maxLength: 512, description: 'Local review thread ID.' },
  reviewID: { type: 'string', minLength: 1, maxLength: 512, description: 'Alias of annotationID; supply at most one.' },
}

export const sketchCommentsReadTool = {
  name: readName,
  description: 'Read local Futureox review threads as bounded comment/annotation records. Without an annotation ID it lists threads with their first message; with one it returns that thread and every message. Filter by pageID, frameID (frame or descendant layer), sectionID (section or descendant layer), resolved state or thread ID. Local document reviews only; there is no workspace sync, read/unread state, reactions, mentions or remote publishing, and unread returns unsupported_filter instead of being ignored.',
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: {
      ...guards,
      ...idProperties,
      threadID: { type: 'string', minLength: 1, maxLength: 512, description: 'Alias of annotationID; supply at most one.' },
      pageID: { type: 'string', minLength: 1, maxLength: 512 },
      frameID: { type: 'string', minLength: 1, maxLength: 512, description: 'Local frame (or graphic frame) ID; includes reviews pinned to it or its descendants.' },
      sectionID: { type: 'string', minLength: 1, maxLength: 512, description: 'Local section or Variant Set ID; includes reviews pinned to it or its descendants.' },
      resolved: { type: 'boolean' },
      unread: { type: 'boolean', description: 'Unsupported locally: local reviews do not store read/unread state and return unsupported_filter.' },
      offset: { type: 'integer', minimum: 0, maximum: 1000000 },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
    },
  },
  annotations: readOnly,
}

export const sketchCommentSaveTool = {
  name: saveName,
  description: 'Save one local automation-authored comment. Supply annotationID/reviewID plus text to reply, or pageID with finite x/y plus text to create a new local thread. Never impersonates a human author; requires current document, session and revision guards.',
  inputSchema: {
    type: 'object', additionalProperties: false,
    required: ['targetDocumentID', 'expectedSession', 'expectedRevision', 'text'],
    properties: {
      ...guards,
      ...idProperties,
      threadID: { type: 'string', minLength: 1, maxLength: 512, description: 'Alias of annotationID; supply at most one.' },
      text: { type: 'string', minLength: 1, maxLength: limits.text },
      pageID: { type: 'string', minLength: 1, maxLength: 512 },
      pageId: { type: 'string', minLength: 1, maxLength: 512, description: 'Alias of pageID; supply at most one.' },
      nodeID: { type: 'string', minLength: 1, maxLength: 512 },
      kind: { type: 'string', enum: ['comment', 'annotation'] },
      x: { type: 'number' },
      y: { type: 'number' },
    },
  },
  annotations: mutating,
}

export const sketchCommentEditTool = {
  name: editName,
  description: 'Edit the text of one local review message. Author and timestamps stay immutable; requires current document, session and revision guards.',
  inputSchema: {
    type: 'object', additionalProperties: false,
    required: ['targetDocumentID', 'expectedSession', 'expectedRevision', 'messageID', 'text'],
    properties: {
      ...guards,
      ...idProperties,
      threadID: { type: 'string', minLength: 1, maxLength: 512, description: 'Alias of annotationID; supply at most one.' },
      messageID: { type: 'string', minLength: 1, maxLength: 512 },
      text: { type: 'string', minLength: 1, maxLength: limits.messageText },
    },
  },
  annotations: mutating,
}

export const sketchCommentDeleteTool = {
  name: deleteName,
  description: 'Delete one local review reply when messageID is supplied, or the whole local review thread otherwise. Requires current document, session and revision guards.',
  inputSchema: {
    type: 'object', additionalProperties: false,
    required: ['targetDocumentID', 'expectedSession', 'expectedRevision'],
    properties: {
      ...guards,
      ...idProperties,
      threadID: { type: 'string', minLength: 1, maxLength: 512, description: 'Alias of annotationID; supply at most one.' },
      messageID: { type: 'string', minLength: 1, maxLength: 512 },
    },
  },
  annotations: mutating,
}

export function sketchCommentTools(names) {
  const tools = []
  if (!names.has('design_document_get')) return tools
  const canList = names.has('design_review_list')
  if (canList) tools.push(sketchCommentsReadTool)
  if ((canList && names.has('design_review_reply')) || names.has('design_review_create')) tools.push(sketchCommentSaveTool)
  if (canList && names.has('design_review_edit')) tools.push(sketchCommentEditTool)
  if (canList && (names.has('design_review_deleteMessage') || names.has('design_review_delete'))) tools.push(sketchCommentDeleteTool)
  return tools
}

export const isSketchCommentTool = name => [readName, saveName, editName, deleteName].includes(name)

function nativeFailure(method, reply) {
  const code = typeof reply?.error?.code === 'string' ? reply.error.code : ''
  if (['stale_revision', 'revision_conflict', 'stale_notification_revision'].includes(code)) return failure(method, 'revision_mismatch', 'The document changed; read the current overview before retrying.')
  if (['session_mismatch', 'stale_session', 'session_closed'].includes(code)) return failure(method, 'session_mismatch', 'The authorized editor session changed.')
  if (code === 'missing_revision') return failure(method, 'invalid_params', 'A current document, session and revision guard is required.')
  if (code === 'invalid_params') return failure(method, 'invalid_params', typeof reply.error.message === 'string' ? reply.error.message : 'Invalid comment arguments.')
  return failure(method, 'comment_unavailable', 'The local review operation did not complete.')
}

function commonGuards(method, args, target, required) {
  if (!isRecord(args)) return { error: failure(method, 'invalid_params', 'Expected an arguments object.') }
  if (args.targetDocumentID !== undefined && !validId(args.targetDocumentID)) return { error: failure(method, 'invalid_params', 'targetDocumentID must be a bounded identifier.') }
  if (args.expectedSession !== undefined && !counter(args.expectedSession)) return { error: failure(method, 'invalid_params', 'expectedSession must be a nonnegative safe integer.') }
  if (args.expectedRevision !== undefined && !counter(args.expectedRevision)) return { error: failure(method, 'invalid_params', 'expectedRevision must be a nonnegative safe integer.') }
  if (required && (args.targetDocumentID === undefined || args.expectedSession === undefined || args.expectedRevision === undefined)) {
    return { error: failure(method, 'invalid_params', 'Supply targetDocumentID, expectedSession and expectedRevision from the current overview.') }
  }
  if (args.targetDocumentID !== undefined && args.targetDocumentID !== target.documentId) {
    return { error: failure(method, 'document_mismatch', 'The requested document is not the granted document.') }
  }
  if (args.expectedSession !== undefined && args.expectedSession !== target.session) {
    return { error: failure(method, 'session_mismatch', 'The requested session is not the granted editor session.') }
  }
  return { request: {
    ...(args.targetDocumentID === undefined ? {} : { documentId: args.targetDocumentID }),
    ...(args.expectedSession === undefined ? {} : { session: args.expectedSession }),
    ...(args.expectedRevision === undefined ? {} : { expectedRevision: args.expectedRevision }),
  } }
}

function threadId(args) {
  const ids = [args.annotationID, args.reviewID, args.threadID].filter(value => value !== undefined)
  if (ids.length > 1) return { error: failure('', 'invalid_params', 'Supply at most one of annotationID, reviewID or threadID.') }
  if (ids.length && !validId(ids[0])) return { error: failure('', 'invalid_params', 'The review ID must be a bounded identifier.') }
  return { id: ids[0] }
}

async function nativeCall(operation, method, nativeName, params, request, context, terminalSignal) {
  const reply = await operation.callTool(nativeName, { params, ...request }, context)
  context?.signal?.throwIfAborted()
  terminalSignal?.throwIfAborted()
  if (reply?.ok !== true) return { error: nativeFailure(method, reply) }
  const target = operation.target
  if (reply.documentId !== target.documentId || reply.session !== target.session || !counter(reply.revision)) {
    return { error: failure(method, 'invalid_comments_snapshot', 'The native review receipt did not match the granted document and session.') }
  }
  if (request.expectedRevision !== undefined && reply.revision < request.expectedRevision) {
    return { error: failure(method, 'invalid_comments_snapshot', 'The native review receipt revision went backwards.') }
  }
  return { reply }
}

function operationResult(method, reply) {
  const result = reply?.result
  if (isRecord(result) && Array.isArray(result.operations) && result.operations.length === 1 &&
      isRecord(result.operations[0]) && result.operations[0].method === method && result.operations[0].result !== undefined) {
    return result.operations[0].result
  }
  return result
}

function reviewThread(review, includeAllMessages) {
  const messages = Array.isArray(review.messages) ? review.messages : []
  const mapped = messages.map(message => ({
    id: message?.id, author: message?.author, text: message?.text, createdAt: message?.createdAt,
  }))
  return {
    id: review.id, pageId: review.pageId, ...(review.nodeId === undefined ? {} : { nodeId: review.nodeId }),
    kind: review.kind, resolved: review.resolved, position: review.position,
    ...(review.category === undefined ? {} : { category: review.category }),
    ...(review.properties === undefined ? {} : { properties: review.properties }),
    ...(review.pinnedProperties === undefined ? {} : { pinnedProperties: review.pinnedProperties }),
    messageCount: mapped.length,
    messages: includeAllMessages ? mapped : mapped.slice(0, 1),
    truncated: !includeAllMessages && mapped.length > 1,
  }
}

function validReview(review) {
  return isRecord(review) && validId(review.id) && validId(review.pageId) &&
    (review.nodeId === undefined || validId(review.nodeId)) &&
    (review.kind === 'comment' || review.kind === 'annotation') && typeof review.resolved === 'boolean' &&
    isRecord(review.position) && finite(review.position.x) && finite(review.position.y) &&
    Array.isArray(review.messages) && review.messages.length > 0 && review.messages.length <= 1000 &&
    review.messages.every(message => isRecord(message) && validId(message.id) && typeof message.author === 'string' &&
      typeof message.text === 'string' && message.text.length <= limits.messageText && finite(message.createdAt))
}

function commentHierarchy(doc, hiddenPages) {
  if (!Array.isArray(doc.pages) || !isRecord(doc.nodes) || !counter(doc.nodeCount)) {
    return null
  }
  const parent = new Map(), seen = new Set(), pageByNode = new Map(), pending = []
  for (const page of doc.pages) {
    if (!isRecord(page) || !validId(page.id) || !Array.isArray(page.children) || !page.children.every(validId)) {
      return null
    }
    const isHiddenPage = hiddenPages.has(page.id) || page.internalOnly === true
    for (let i = page.children.length - 1; i >= 0; i--) pending.push([page.children[i], page.id, isHiddenPage ? null : page.id])
  }
  while (pending.length) {
    const [childId, parentId, visiblePageId] = pending.pop()
    if (seen.has(childId) || !Object.hasOwn(doc.nodes, childId)) {
      return null
    }
    const child = doc.nodes[childId]
    if (!isRecord(child) || child.id !== childId || typeof child.kind !== 'string' ||
        !Array.isArray(child.children) || !child.children.every(validId)) {
      return null
    }
    seen.add(childId)
    if (visiblePageId !== null) pageByNode.set(childId, visiblePageId)
    parent.set(childId, parentId)
    for (let i = child.children.length - 1; i >= 0; i--) pending.push([child.children[i], childId, visiblePageId])
  }
  if (Object.keys(doc.nodes).length !== doc.nodeCount || (seen.size !== doc.nodeCount && !validArchivedComponents(doc, seen))) {
    return null
  }
  return { parent, nodes: doc.nodes, pageByNode }
}

export async function callSketchCommentTool(name, operation, args, context, terminalSignal, names) {
  if (!isSketchCommentTool(name)) return failure(name, 'unsupported_method', 'This Sketch comment tool is not implemented in the local compatibility catalog.')
  if (!isRecord(args)) return failure(name, 'invalid_params', 'Expected an arguments object.')
  const schema = { [readName]: sketchCommentsReadTool, [saveName]: sketchCommentSaveTool, [editName]: sketchCommentEditTool, [deleteName]: sketchCommentDeleteTool }[name]
  const allowed = Object.keys(schema.inputSchema.properties)
  if (Object.keys(args).some(key => !allowed.includes(key))) return failure(name, 'invalid_params', 'Unknown comment argument.')
  if (name === readName) return readComments(args, false)

  async function readComments(args, checkOnly) {
    if (!names.has('design_review_list')) return failure(name, 'unsupported_method', 'This bridge grant does not expose local review reads.')
    const guard = commonGuards(name, args, operation.target, false)
    if (guard.error) return guard.error
    if (args.pageID !== undefined && !validId(args.pageID)) return failure(name, 'invalid_params', 'pageID must be a bounded identifier.')
    if (args.frameID !== undefined && !validId(args.frameID)) return failure(name, 'invalid_params', 'frameID must be a bounded identifier.')
    if (args.sectionID !== undefined && !validId(args.sectionID)) return failure(name, 'invalid_params', 'sectionID must be a bounded identifier.')
    if ((args.frameID !== undefined || args.sectionID !== undefined) && !names.has('design_document_get')) {
      return failure(name, 'unsupported_filter', 'Filtering local reviews by frameID or sectionID requires the design_document_get grant.')
    }
    if (!names.has('design_document_get')) return failure(name, 'unsupported_method', 'Page metadata is required to read local reviews.')
    if (args.resolved !== undefined && typeof args.resolved !== 'boolean') return failure(name, 'invalid_params', 'resolved must be a boolean.')
    if (args.unread !== undefined) {
      if (typeof args.unread !== 'boolean') return failure(name, 'invalid_params', 'unread must be a boolean.')
      return failure(name, 'unsupported_filter', 'Local reviews do not store read/unread state. Filter by pageID, frameID, sectionID, resolved or annotationID instead.')
    }
    if (args.offset !== undefined && (!Number.isSafeInteger(args.offset) || args.offset < 0 || args.offset > 1000000)) return failure(name, 'invalid_params', 'offset must be a bounded nonnegative safe integer.')
    if (args.limit !== undefined && (!Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > limits.page)) return failure(name, 'invalid_params', 'limit must be an integer from 1 to 100.')
    const chosen = threadId(args)
    if (chosen.error) return { ...chosen.error, method: name }
    const id = chosen.id
    const fetchPage = async (request, offset, limit) => {
      const reply = await operation.callTool('design_review_list', { params: { ...(args.pageID === undefined ? {} : { pageId: args.pageID }), offset, limit }, ...request }, context)
      context?.signal?.throwIfAborted()
      terminalSignal?.throwIfAborted()
      if (reply?.ok !== true) return { error: nativeFailure(name, reply) }
      if (reply.documentId !== operation.target.documentId || reply.session !== operation.target.session || !counter(reply.revision) ||
          !isRecord(reply.result) || !Array.isArray(reply.result.items) || !counter(reply.result.total) ||
          !(reply.result.nextOffset === null
            ? (offset >= reply.result.total ? reply.result.items.length === 0 : offset + reply.result.items.length === reply.result.total)
            : (counter(reply.result.nextOffset) &&
              reply.result.nextOffset > offset && reply.result.nextOffset === offset + reply.result.items.length &&
              reply.result.nextOffset < reply.result.total))) {
        return { error: failure(name, 'invalid_comments_snapshot', 'The native review list is incomplete or not bound to the authorized snapshot.') }
      }
      if (args.expectedRevision !== undefined && reply.revision !== args.expectedRevision) {
        return { error: failure(name, 'revision_mismatch', 'The requested revision is not current.') }
      }
      if (reply.result.items.length > limit || reply.result.items.some(review => !validReview(review) || !pageIds.has(review.pageId))) return { error: failure(name, 'invalid_comments_snapshot', 'The native review list contains an invalid review record.') }
      return { reply }
    }
    const offset = args.offset ?? 0, limit = args.limit ?? 50
    const needHierarchy = args.frameID !== undefined || args.sectionID !== undefined
    let hiddenPages, pageIds
    let hierarchy
    let snapshotDoc
    let revision
    {
      const reply = await operation.callTool('design_document_get', {
        params: needHierarchy ? { includeNodes: true } : {},
        documentId: operation.target.documentId,
        session: operation.target.session,
        ...(args.expectedRevision === undefined ? {} : { expectedRevision: args.expectedRevision }),
      }, context)
      context?.signal?.throwIfAborted()
      terminalSignal?.throwIfAborted()
      if (reply?.ok !== true) return nativeFailure(name, reply)
      if (reply.documentId !== operation.target.documentId || reply.session !== operation.target.session || !counter(reply.revision)) {
        return failure(name, 'invalid_comments_snapshot', 'The local document snapshot receipt did not match the granted document and session.')
      }
      if (args.expectedRevision !== undefined && reply.revision !== args.expectedRevision) {
        return failure(name, 'revision_mismatch', 'The requested revision is not current.')
      }
      const doc = reply.result
      if (!isRecord(doc) || doc.id !== operation.target.documentId || !Array.isArray(doc.pages)) {
        return failure(name, 'invalid_comments_snapshot', 'The local document snapshot for comment filtering is incomplete or malformed.')
      }
      snapshotDoc = doc
      const hiddenResult = protectedPageIds(doc, { strict: true })
      if (hiddenResult.error) {
        return failure(name, 'invalid_comments_snapshot', hiddenResult.error)
      }
      hiddenPages = hiddenResult.hidden
      pageIds = new Set(doc.pages.map(page => page.id))
      revision = reply.revision
      if (args.pageID !== undefined && hiddenPages.has(args.pageID)) {
        return failure(name, 'not_found', 'The requested local page is not present in the granted document.')
      }
      if (needHierarchy) {
        hierarchy = commentHierarchy(doc, hiddenPages)
        if (!hierarchy) return failure(name, 'invalid_comments_snapshot', 'The local comment hierarchy is incomplete or inconsistent.')
        if (args.frameID !== undefined) {
          if (!Object.hasOwn(hierarchy.nodes, args.frameID) || !hierarchy.pageByNode.has(args.frameID)) {
            return failure(name, 'not_found', 'The requested local frame is not present in the granted document.')
          }
          const targetNode = hierarchy.nodes[args.frameID]
          if (targetNode.kind !== 'frame' || targetNode.componentSet === true ||
              Boolean(targetNode.component) || Boolean(targetNode.instance)) {
            return failure(name, 'invalid_params', 'frameID must reference a local frame node.')
          }
        }
        if (args.sectionID !== undefined) {
          if (!Object.hasOwn(hierarchy.nodes, args.sectionID) || !hierarchy.pageByNode.has(args.sectionID)) {
            return failure(name, 'not_found', 'The requested local section is not present in the granted document.')
          }
          const targetNode = hierarchy.nodes[args.sectionID]
          const isSectionOrVariantSet =
            targetNode.kind === 'section' || targetNode.kind === 'componentSet' || targetNode.componentSet === true
          if (!isSectionOrVariantSet) {
            return failure(name, 'invalid_params', 'sectionID must reference a local section or Variant Set node.')
          }
        }
      }
    }
    const scan = id !== undefined || args.resolved !== undefined || args.pageID !== undefined ||
      args.frameID !== undefined || args.sectionID !== undefined || hiddenPages.size > 0
    let reviews = [], total, nextOffset
    if (scan) {
      let at = 0
      while (true) {
        if (at >= limits.scan) return failure(name, 'comment_limit', 'The local review scan exceeds the bounded limit; narrow the page, frame, section or resolve filter.')
        const listed = await fetchPage(guard.request, at, limits.page)
        if (listed.error) return listed.error
        if (revision !== undefined && listed.reply.revision !== revision) {
          return failure(name, 'revision_mismatch', 'The document changed during the local review scan; retry from a fresh overview.')
        }
        revision = listed.reply.revision
        // In single-thread mode do not retain unrelated message payloads.
        for (const review of listed.reply.result.items) {
          if (id === undefined || review.id === id) reviews.push(review)
        }
        if (listed.reply.result.nextOffset === null || listed.reply.result.items.length === 0) break
        at = listed.reply.result.nextOffset
      }
      const inSubtree = (review, ancestorId) => {
        if (review.nodeId === undefined) return false
        if (review.nodeId === ancestorId) return true
        if (!hierarchy) return false
        let cursor = review.nodeId
        for (let depth = 0; cursor !== undefined; depth++) {
          if (depth > limits.scan) return false
          if (cursor === ancestorId) return true
          cursor = hierarchy.parent.get(cursor)
        }
        return false
      }
      if (id !== undefined && reviews.length > 1) return failure(name, 'invalid_comments_snapshot', 'Ambiguous review identifier.')
      if (!hierarchy && hiddenPages.size > 0 && reviews.some(review => review.nodeId !== undefined)) {
        if (isRecord(snapshotDoc?.nodes) && counter(snapshotDoc?.nodeCount)) {
          hierarchy = commentHierarchy(snapshotDoc, hiddenPages)
          if (!hierarchy) return failure(name, 'invalid_comments_snapshot', 'The local comment hierarchy is incomplete or inconsistent.')
        } else {
          const fullReply = await operation.callTool('design_document_get', {
            params: { includeNodes: true },
            documentId: operation.target.documentId,
            session: operation.target.session,
            expectedRevision: revision,
          }, context)
          context?.signal?.throwIfAborted()
          terminalSignal?.throwIfAborted()
          if (fullReply?.ok !== true) return nativeFailure(name, fullReply)
          if (fullReply.documentId !== operation.target.documentId || fullReply.session !== operation.target.session || !counter(fullReply.revision)) {
            return failure(name, 'invalid_comments_snapshot', 'The local document snapshot receipt did not match the granted document and session.')
          }
          if (fullReply.revision !== revision) {
            return failure(name, 'revision_mismatch', 'The document changed during the local review scan; retry from a fresh overview.')
          }
          const fullDoc = fullReply.result
          if (!isRecord(fullDoc) || fullDoc.id !== operation.target.documentId || !Array.isArray(fullDoc.pages)) {
            return failure(name, 'invalid_comments_snapshot', 'The local document snapshot for comment filtering is incomplete or malformed.')
          }
          const fullHidden = protectedPageIds(fullDoc, { strict: true })
          if (fullHidden.error) return failure(name, 'invalid_comments_snapshot', fullHidden.error)
          hiddenPages = fullHidden.hidden
          hierarchy = commentHierarchy(fullDoc, hiddenPages)
          if (!hierarchy) return failure(name, 'invalid_comments_snapshot', 'The local comment hierarchy is incomplete or inconsistent.')
        }
      }
      reviews = reviews.filter(review =>
        !hiddenPages.has(review.pageId) &&
        (!hierarchy || review.nodeId === undefined || !Object.hasOwn(hierarchy.nodes, review.nodeId) || hierarchy.pageByNode.has(review.nodeId)) &&
        (id === undefined || review.id === id) &&
        (args.resolved === undefined || review.resolved === args.resolved) &&
        (args.pageID === undefined || review.pageId === args.pageID) &&
        (args.frameID === undefined || inSubtree(review, args.frameID)) &&
        (args.sectionID === undefined || inSubtree(review, args.sectionID)))
      total = reviews.length
    } else {
      const listed = await fetchPage(guard.request, offset, limit)
      if (listed.error) return listed.error
      if (revision !== undefined && listed.reply.revision !== revision) {
        return failure(name, 'revision_mismatch', 'The document changed during the local review scan; retry from a fresh overview.')
      }
      revision = listed.reply.revision
      reviews = listed.reply.result.items
      total = listed.reply.result.total
      nextOffset = listed.reply.result.nextOffset
    }
    if (id !== undefined) {
      const review = reviews.find(review => review.id === id)
      if (!review) return failure(name, 'not_found', 'The requested local review is not present in the granted document.')
      if (checkOnly) return { ok: true }
      const thread = reviewThread(review, true)
      const result = { format, compatibility: 'partial-local', documentID: operation.target.documentId, thread }
      if (Buffer.byteLength(JSON.stringify(result)) > limits.outputBytes) return failure(name, 'comment_limit', 'The complete comment thread exceeds the local response limit; no partial thread was returned.')
      return { ok: true, method: name, documentId: operation.target.documentId, session: operation.target.session, revision, result }
    }
    if (scan) {
      reviews = reviews.slice(offset, offset + limit)
      nextOffset = offset + reviews.length < total ? offset + reviews.length : null
    }
    const result = {
      format, compatibility: 'partial-local', documentID: operation.target.documentId,
      threads: reviews.map(review => reviewThread(review, false)),
      total, offset, limit, nextOffset,
    }
    if (Buffer.byteLength(JSON.stringify(result)) > limits.outputBytes) return failure(name, 'comment_limit', 'The complete comment list exceeds the local response limit; request a smaller limit.')
    return { ok: true, method: name, documentId: operation.target.documentId, session: operation.target.session, revision, result }
  }
  // Resolve existing threads through the same protected-page filter as reads.
  // Reuse the original revision for the check and the mutation so a change of
  // page or thread between calls is rejected by the native revision guard.
  const verifyThread = async id => {
    const read = await readComments({
      targetDocumentID: args.targetDocumentID, expectedSession: args.expectedSession,
      expectedRevision: args.expectedRevision, annotationID: id,
    }, true)
    return read.ok ? null : read
  }
  if (name === saveName) {
    const guard = commonGuards(name, args, operation.target, true)
    if (guard.error) return guard.error
    const chosen = threadId(args)
    if (chosen.error) return { ...chosen.error, method: name }
    if (typeof args.text !== 'string' || !args.text.trim() || args.text.length > limits.text) return failure(name, 'invalid_params', 'text must be a nonempty string of at most 10000 characters.')
    if (chosen.id !== undefined) {
      if (!names.has('design_review_reply')) return failure(name, 'unsupported_method', 'This bridge grant does not expose local review replies.')
      if (args.pageID !== undefined || args.pageId !== undefined || args.nodeID !== undefined || args.kind !== undefined || args.x !== undefined || args.y !== undefined) {
        return failure(name, 'invalid_params', 'Reply mode accepts only the review ID and text.')
      }
      const denied = await verifyThread(chosen.id)
      if (denied) return denied
      const reply = await nativeCall(operation, name, 'design_review_reply', { id: chosen.id, text: args.text }, guard.request, context, terminalSignal)
      if (reply.error) return reply.error
      const result = { format, compatibility: 'partial-local', documentID: operation.target.documentId, message: operationResult('review.reply', reply.reply) }
      return { ok: true, method: name, documentId: operation.target.documentId, session: operation.target.session, revision: reply.reply.revision, result }
    }
    if (!names.has('design_review_create')) return failure(name, 'unsupported_method', 'This bridge grant does not expose local review creation.')
    if (args.pageID !== undefined && args.pageId !== undefined) return failure(name, 'invalid_params', 'Supply at most one of pageID or pageId.')
    const pageId = args.pageID ?? args.pageId
    if (!validId(pageId) || !finite(args.x) || !finite(args.y)) return failure(name, 'invalid_params', 'Supply annotationID to reply, or pageID with finite x/y to create a thread.')
    if (args.nodeID !== undefined && !validId(args.nodeID)) return failure(name, 'invalid_params', 'nodeID must be a bounded identifier.')
    if (args.kind !== undefined && args.kind !== 'comment' && args.kind !== 'annotation') return failure(name, 'invalid_params', 'kind must be comment or annotation.')
    if (!names.has('design_document_get')) return failure(name, 'unsupported_method', 'The local page metadata is required to create a comment.')
    const snapshot = await nativeCall(operation, name, 'design_document_get', args.nodeID === undefined ? {} : { includeNodes: true }, guard.request, context, terminalSignal)
    if (snapshot.error) return snapshot.error
    const doc = snapshot.reply.result
    if (snapshot.reply.revision !== guard.request.expectedRevision || !isRecord(doc) ||
        doc.id !== operation.target.documentId || !Array.isArray(doc.pages)) {
      return failure(name, 'invalid_comments_snapshot', 'The local page snapshot is incomplete or stale.')
    }
    const pages = protectedPageIds(doc,{strict:true})
    if (pages.error) return failure(name,'invalid_comments_snapshot',pages.error)
    if (pages.hidden.has(pageId) || !doc.pages.some(page => page?.id === pageId)) {
      return failure(name,'not_found','The requested page is unavailable.')
    }
    if (args.nodeID !== undefined) {
      const hierarchy = commentHierarchy(doc, pages.hidden)
      if (!hierarchy) return failure(name, 'invalid_comments_snapshot', 'The local comment hierarchy is incomplete or inconsistent.')
      if (hierarchy.pageByNode.get(args.nodeID) !== pageId) return failure(name, 'not_found', 'The requested layer is unavailable on this page.')
    }
    const params = { pageId, x: args.x, y: args.y, text: args.text,
      ...(args.nodeID === undefined ? {} : { nodeId: args.nodeID }), ...(args.kind === undefined ? {} : { kind: args.kind }) }
    const reply = await nativeCall(operation, name, 'design_review_create', params, guard.request, context, terminalSignal)
    if (reply.error) return reply.error
    const result = { format, compatibility: 'partial-local', documentID: operation.target.documentId, thread: operationResult('review.create', reply.reply) }
    return { ok: true, method: name, documentId: operation.target.documentId, session: operation.target.session, revision: reply.reply.revision, result }
  }
  if (name === editName) {
    if (!names.has('design_review_edit')) return failure(name, 'unsupported_method', 'This bridge grant does not expose local review edits.')
    const guard = commonGuards(name, args, operation.target, true)
    if (guard.error) return guard.error
    const chosen = threadId(args)
    if (chosen.error) return { ...chosen.error, method: name }
    if (chosen.id === undefined || !validId(args.messageID) || typeof args.text !== 'string' || !args.text.trim() || args.text.length > limits.messageText) {
      return failure(name, 'invalid_params', 'Supply annotationID, messageID and bounded text.')
    }
    const denied = await verifyThread(chosen.id)
    if (denied) return denied
    const reply = await nativeCall(operation, name, 'design_review_edit', { id: chosen.id, messageId: args.messageID, text: args.text }, guard.request, context, terminalSignal)
    if (reply.error) return reply.error
    const result = { format, compatibility: 'partial-local', documentID: operation.target.documentId, message: operationResult('review.edit', reply.reply) }
    return { ok: true, method: name, documentId: operation.target.documentId, session: operation.target.session, revision: reply.reply.revision, result }
  }
  if (name === deleteName) {
    const guard = commonGuards(name, args, operation.target, true)
    if (guard.error) return guard.error
    const chosen = threadId(args)
    if (chosen.error) return { ...chosen.error, method: name }
    if (chosen.id === undefined) return failure(name, 'invalid_params', 'Supply annotationID to delete a thread or reply.')
    if (args.messageID !== undefined && !validId(args.messageID)) return failure(name, 'invalid_params', 'messageID must be a bounded identifier.')
    const nativeName = args.messageID === undefined ? 'design_review_delete' : 'design_review_deleteMessage'
    if (!names.has(nativeName)) return failure(name, 'unsupported_method', 'This bridge grant does not expose that local review deletion.')
    const params = args.messageID === undefined ? { id: chosen.id } : { id: chosen.id, messageId: args.messageID }
    const denied = await verifyThread(chosen.id)
    if (denied) return denied
    const reply = await nativeCall(operation, name, nativeName, params, guard.request, context, terminalSignal)
    if (reply.error) return reply.error
    const extracted = operationResult(nativeName === 'design_review_deleteMessage' ? 'review.deleteMessage' : 'review.delete', reply.reply)
    const result = { format, compatibility: 'partial-local', documentID: operation.target.documentId, ...(isRecord(extracted) ? extracted : { id: chosen.id }) }
    return { ok: true, method: name, documentId: operation.target.documentId, session: operation.target.session, revision: reply.reply.revision, result }
  }
  return failure(name, 'unsupported_method', 'This Sketch comment tool is not implemented in the local compatibility catalog.')
}
