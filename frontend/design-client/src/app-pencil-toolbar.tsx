import { lazy, Suspense, type ComponentProps } from 'react'
import type { CanvasFreehandToolbar as Toolbar } from './CanvasFreehandToolbar'

const Pencil = lazy(() => import('./CanvasFreehandToolbar').then(m => ({ default: m.CanvasFreehandToolbar })))

// Suspend just this slot while the shared editor chunk loads.
export function CanvasFreehandToolbar(props: ComponentProps<typeof Toolbar>) {
  return <Suspense fallback={null}><Pencil {...props} /></Suspense>
}
