import type { Ref } from 'react'
import type { Editor } from './engine'
import type { Point, Bounds } from './model'
import type { DesignCheckVisual } from './check-designs-request'
import type { OpeningView } from './source-opening-preview'
import type { StartupPreview as StartupPixels, PreviewPixels } from './startup-preview'
import type { SourceCanvasSnapshot } from './desktop'
import type { NativeSourceStatus } from './kernel/NativeSourceSurface'
import type { AnimationSample } from './animation'

export type CanvasProps = {
  sketchPrototype?: boolean
  renderPaused?: boolean
  releaseRetainedSource?: boolean
  animation?: AnimationSample
  checkVisual?: DesignCheckVisual
  editor: Editor; pencilDocked?: boolean; vectorToolbarDocked?: boolean; zoomControlsTarget?: HTMLElement | null; compactChrome?: boolean
  fitInitialSession?: number
  blurEffectIndex?: number; blurStopIndex?: number; onSelectBlurStop?: (index: number) => void; onExitBlurEdit?: () => void
  editTextRef?: Ref<(id: string) => void>
  onEditSpecification?: (id: string) => void
  onToggleUi?: () => void
  interfaceVisible?: boolean
  inspectorVisible?: boolean
  onPreviewFlow?: (startNode: string) => void
  startupPreview?: StartupPixels; loading?: boolean; suppressLoadingPlaceholder?: boolean
  onOpeningStatus?: (status: 'ready' | 'failed') => void
  focusedMaterial?:number;onSourceDetail?:(roots:number[])=>void;onSourceViewport?:(box:import('./desktop').SourceCanvasBox,anchor?:Point,density?:number)=>void;hideNative?:boolean;parkNative?:boolean
  openingPage?:string
  sourcePageBoxes?:import('./desktop').SourceCanvasBox[]
  openingSource?:OpeningView
  onSourcePresented?:(view:{x:number;y:number;zoom:number})=>void
  prepareSourceDisplay?:boolean
  nativeSource?:SourceCanvasSnapshot
  onNativeSourceStatus?:(status:NativeSourceStatus)=>void
  pickSourceMaterial?:(point:Point)=>import('./desktop').SourceCanvasItem|undefined
  onSelectSourcePoint?:(point:Point)=>void
  onInteractSourcePoint?:(point:Point,options?:import('./LargeDocumentWorkspace').SourcePointInteraction)=>boolean
  selectedMaterialBox?:Bounds
  onOpenSourcePoint?:(point:Point)=>void
  onCapturePreview?: (document: import('./model').DesignDocument, version: number, pixels: PreviewPixels) => Promise<void>
}
