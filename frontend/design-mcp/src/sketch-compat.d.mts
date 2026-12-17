import type { BackendContext, OperationBackend, ToolDefinition } from './operation-backend.mjs'
export declare class SketchCompatibilityBackend {
  constructor(options: {
    connect: () => OperationBackend | Promise<OperationBackend>
    terminalSignal?: AbortSignal
    close?: () => void | Promise<void>
  })
  readonly terminalSignal?: AbortSignal
  readonly toolCatalogStatic: true
  listTools(context?: BackendContext): Promise<ToolDefinition[]>
  callTool(name: string, args: Record<string, unknown>, context?: BackendContext): Promise<unknown>
  close(): void | Promise<void>
}
