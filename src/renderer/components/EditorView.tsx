import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { mediaKindOf } from '@shared/types'
import type {
  AnnotationDoc,
  FreehandShape,
  LibraryItem,
  Rect,
  RedactShape,
  Shape,
  TextShape
} from '@shared/types'
import {
  bboxOfPoints,
  deriveStepIndices,
  hitTest,
  normalizeRect,
  renderDocument,
  translateShape
} from '../lib/render'
import { TOOLS, toolForKey, type ToolId } from '../lib/tools'
import {
  DETECTOR_AVAILABLE,
  detectSensitiveRegions,
  redactionChipLabel,
  revertWarning,
  toRedactions,
  type DetectionState
} from '../lib/detect'
import {
  averageRgb,
  formatRatio,
  luminanceExtremes,
  pickTextColor,
  type ContrastChoice
} from '../lib/contrast'
import { motionDurationMs, prefersReducedMotion } from '../lib/motion'
import { Button, Modal, Spinner } from './ui'
import { cssVar } from '../lib/theme'

/**
 * Tool icons, keyed by the ids in `lib/tools.ts`.
 *
 * Kept apart from the tool table so the table itself stays plain data and the
 * resolved key map can be unit-tested in the node environment, where JSX cannot
 * go. A missing icon is a type error here rather than a blank button.
 */
const TOOL_ICONS: Record<ToolId, React.JSX.Element> = {
  select: <path d="m4 3 7 17 2.5-6.5L20 11 4 3Z" />,
  arrow: <path d="M5 19 19 5M19 5h-8M19 5v8" />,
  rect: <rect x="4" y="6" width="16" height="12" rx="2" />,
  ellipse: <ellipse cx="12" cy="12" rx="8" ry="6" />,
  line: <path d="M4 20 20 4" />,
  freehand: <path d="M3 18c3.5 0 3.5-9 7-9s3.5 9 7 9 4-4 4-4" />,
  text: <path d="M5 6h14M12 6v12M9 18h6" />,
  highlight: <path d="M4 20h16M6 16l8-10 4 4-8 10H6v-4Z" />,
  step: <circle cx="12" cy="12" r="7" />,
  blur: <path d="M12 3c3.5 4 5.5 6.7 5.5 9a5.5 5.5 0 0 1-11 0c0-2.3 2-5 5.5-9Z" />,
  pixelate: <path d="M4 8h4v4H4zM12 8h4v4h-4zM8 12h4v4H8zM16 12h4v4h-4z" />,
  /* UX-ANN.4: the redaction affordance is a shield, matching the glyph drawn on
     the canvas, so the tool and its result read as the same thing. */
  redact: <path d="M12 3 5 6v6c0 4 3 7 7 9 4-2 7-5 7-9V6l-7-3Z" />,
  spotlight: <path d="M12 6a6 6 0 1 1 0 12 6 6 0 0 1 0-12ZM3 3l2 2M21 3l-2 2M3 21l2-2M21 21l-2-2" />,
  magnify: <path d="M11 4a7 7 0 1 1 0 14 7 7 0 0 1 0-14ZM16 16l4.5 4.5M8.5 11h5M11 8.5v5" />,
  crop: <path d="M6 2v16h16M2 6h16v16" />
}

const SWATCHES = ['#ff4d4f', '#ff9f0a', '#ffd60a', '#32d74b', '#4c8dff', '#bf5af2', '#ffffff', '#0a0c10']

const MAX_HISTORY = 50

/** Minimum pointer travel, in image px, before a freehand point is recorded. */
const FREEHAND_MIN_STEP = 1.5

function emptyDoc(): AnnotationDoc {
  return { version: 1, shapes: [], crop: null }
}

function uid(): string {
  return Math.random().toString(36).slice(2, 10)
}

function isAutoRedaction(s: Shape): s is RedactShape & { auto: { label: string; confidence: number } } {
  return s.kind === 'redact' && s.auto !== undefined
}

export function EditorView({
  item,
  onClose,
  onSaved,
  notify,
  toastSlot
}: {
  item: LibraryItem
  onClose: () => void
  onSaved: (item: LibraryItem) => void
  notify: (msg: string, tone?: 'ok' | 'err') => void
  /**
   * The app's toast stack, anchored by this view instead of by the viewport.
   *
   * A `fixed bottom-right` stack overlaps the properties bar below, hiding the
   * colour swatches and zoom controls behind a notification the user did not
   * ask to have there. Rendering it directly above that bar means a taller,
   * wrapped bar still pushes the toasts up rather than being covered — no
   * measured offset to drift out of sync.
   */
  toastSlot?: ReactNode
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement | null>(null)

  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  /**
   * One atomic history state with a pure reducer. Calling setFuture/setDoc from
   * inside a setHistory updater is an impure reducer - StrictMode double-invokes
   * updaters, which duplicated entries, and it would misbehave under concurrent
   * rendering.
   */
  const [hist, setHist] = useState<{
    past: AnnotationDoc[]
    present: AnnotationDoc
    future: AnnotationDoc[]
  }>({ past: [], present: item.annotations ?? emptyDoc(), future: [] })
  const doc = hist.present
  const history = hist.past
  const future = hist.future
  const [tool, setTool] = useState<ToolId>('select')
  const [color, setColor] = useState(SWATCHES[0])
  const [stroke, setStroke] = useState(4)
  const [zoom, setZoom] = useState(1)
  const [dirty, setDirty] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  /** Which close the discard dialog is guarding: the editor's own, or the window's. */
  const [confirmClose, setConfirmClose] = useState<false | 'editor' | 'window'>(false)
  const [textDraft, setTextDraft] = useState<{ x: number; y: number; value: string } | null>(null)
  const [cropDraft, setCropDraft] = useState<Rect | null>(null)

  /* Per-tool parameters. Applied at creation time. */
  const [intensity, setIntensity] = useState(14)
  const [dim, setDim] = useState(0.55)
  const [magFactor, setMagFactor] = useState(2)
  const [autoContrast, setAutoContrast] = useState(true)

  /* UX-ANN.2 renumber transition, and UX-A11Y.8 announcements. */
  const [renumber, setRenumber] = useState<{ from: Record<string, number>; progress: number } | null>(
    null
  )
  const rafRef = useRef<number | null>(null)
  const [announcement, setAnnouncement] = useState('')

  /* UX-ANN.3 pre-redaction. */
  const [detection, setDetection] = useState<DetectionState>({ status: 'idle' })
  const [redactionPanelOpen, setRedactionPanelOpen] = useState(false)
  const [revertTarget, setRevertTarget] = useState<RedactShape | null>(null)

  const draggingRef = useRef<{
    start: { x: number; y: number }
    shape: Shape | null
    before?: AnnotationDoc
  } | null>(null)
  const [preview, setPreview] = useState<Shape | null>(null)

  const isVideo = mediaKindOf(item.kind) === 'video'

  /* ---------------- load the source image ---------------- */
  useEffect(() => {
    if (isVideo) {
      setLoading(false)
      return
    }
    let cancelled = false
    let objectUrl: string | null = null
    const img = new Image()
    img.onload = () => {
      if (cancelled) return
      imageRef.current = img
      // Fit the capture to the viewport on open. A full-resolution screenshot is
      // almost always larger than the window, and opening at 100% would put most
      // of the image — and the tools' reach — outside the scroll viewport.
      const wrap = wrapRef.current
      if (wrap) {
        const pad = 64
        const fit = Math.min(
          1,
          (wrap.clientWidth - pad) / img.naturalWidth,
          (wrap.clientHeight - pad) / img.naturalHeight
        )
        setZoom(fit > 0.05 ? fit : 1)
      }
      setLoading(false)
    }
    img.onerror = () => {
      if (cancelled) return
      setLoadError('This capture could not be loaded from disk.')
      setLoading(false)
    }

    // Deliberately NOT `capture://asset/<id>`. An image from a custom scheme is
    // cross-origin to this page, which taints the canvas — and a tainted canvas
    // makes toBlob() and getImageData() throw, silently breaking both Export and
    // Copy. Reading the bytes over IPC and using a same-origin blob: URL keeps
    // the canvas clean.
    void (async () => {
      const res = await window.api.readItemBytes(item.id)
      if (cancelled) return
      if (!res.ok) {
        setLoadError(res.error)
        setLoading(false)
        return
      }
      // Copy out of the view's own byte range — the underlying buffer is typed
      // as ArrayBufferLike, which isn't a valid BlobPart.
      const view = res.value.data
      const buf = view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer
      const blob = new Blob([buf], { type: res.value.mime })
      objectUrl = URL.createObjectURL(blob)
      img.src = objectUrl
    })()

    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [item.id, isVideo])

  /* ---------------- history ---------------- */
  const commit = useCallback((next: AnnotationDoc) => {
    setHist((h) => ({
      past: [...h.past.slice(-(MAX_HISTORY - 1)), h.present],
      present: next,
      future: []
    }))
    setDirty(true)
  }, [])

  /** Updates the document without creating a history entry (live drag feedback). */
  const setPresent = useCallback((fn: (d: AnnotationDoc) => AnnotationDoc) => {
    setHist((h) => ({ ...h, present: fn(h.present) }))
  }, [])

  /** Pushes an explicit before-state, for gestures whose start we snapshotted. */
  const pushHistory = useCallback((before: AnnotationDoc) => {
    setHist((h) => ({
      past: [...h.past.slice(-(MAX_HISTORY - 1)), before],
      present: h.present,
      future: []
    }))
    setDirty(true)
  }, [])

  /* ---------------- UX-ANN.3: pre-redaction on open ---------------- */
  useEffect(() => {
    if (isVideo) return
    let cancelled = false
    setDetection({ status: 'loading' })
    detectSensitiveRegions({ itemId: item.id, width: item.width, height: item.height })
      .then((regions) => {
        if (cancelled) return
        setDetection({ status: 'ready', regions })
        if (regions.length === 0) return
        setPresent((d) => {
          // Reopening an item whose auto-redactions were already saved must not
          // stack a second copy on top of the first.
          const known = new Set(d.shapes.map((s) => s.id))
          const fresh = toRedactions(regions).filter((s) => !known.has(s.id))
          if (fresh.length === 0) return d
          // Prepended, so later user annotations paint on top of a redaction
          // rather than under it.
          return { ...d, shapes: [...fresh, ...d.shapes] }
        })
        setDirty(true)
        setAnnouncement(redactionChipLabel(regions.length))
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setDetection({
          status: 'error',
          message: err instanceof Error ? err.message : String(err)
        })
      })
    return () => {
      cancelled = true
    }
  }, [item.id, item.width, item.height, isVideo, setPresent])

  const autoRedactions = useMemo(() => doc.shapes.filter(isAutoRedaction), [doc.shapes])

  /* ---------------- UX-ANN.2 renumber transition ---------------- */
  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
    }
  }, [])

  /**
   * Runs the 200 ms badge cross-fade.
   *
   * UX-A11Y.7 requires a static variant, and CSS cannot deliver it here: the
   * badges are canvas pixels, so `@media (prefers-reduced-motion)` in
   * styles.css has no reach. The branch is therefore in JS, and the reduced
   * path is not "no feedback" — the live region still announces the renumber,
   * which is the accessible equivalent of watching it happen.
   */
  const startRenumber = useCallback((from: Record<string, number>) => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
    if (prefersReducedMotion()) {
      setRenumber(null)
      return
    }
    const duration = motionDurationMs('--motion-panel', 200)
    const t0 = performance.now()
    setRenumber({ from, progress: 0 })
    const tick = (): void => {
      const p = Math.min(1, (performance.now() - t0) / duration)
      if (p >= 1) {
        rafRef.current = null
        setRenumber(null)
        return
      }
      setRenumber({ from, progress: p })
      rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
  }, [])

  /* ---------------- redraw ---------------- */
  const redraw = useCallback(() => {
    const canvas = canvasRef.current
    const img = imageRef.current
    if (!canvas || !img) return
    const working: AnnotationDoc = preview
      ? { ...doc, shapes: [...doc.shapes, preview] }
      : doc
    renderDocument(canvas, img, { width: item.width, height: item.height }, working, {
      renumber
    })

    // Selection affordance draws on top and is never part of the document.
    if (selectedId) {
      const s = doc.shapes.find((x) => x.id === selectedId)
      const ctx = canvas.getContext('2d')
      if (s && ctx) {
        const r = normalizeRect(s)
        const off = doc.crop ? normalizeRect(doc.crop) : { x: 0, y: 0 }
        ctx.save()
        ctx.strokeStyle = cssVar('--color-accent', '#5a97ff')
        ctx.lineWidth = 2 / zoom
        ctx.setLineDash([6 / zoom, 4 / zoom])
        const pad = 6
        ctx.strokeRect(
          r.x - off.x - pad,
          r.y - off.y - pad,
          Math.max(r.width, 2) + pad * 2,
          Math.max(r.height, 2) + pad * 2
        )
        ctx.restore()
      }
    }

    if (cropDraft) {
      const ctx = canvas.getContext('2d')
      const r = normalizeRect(cropDraft)
      if (ctx) {
        // cropDraft is in image space; the canvas is crop-relative when a crop is
        // already applied. Convert once, here, rather than mixing the two spaces.
        const off = doc.crop ? normalizeRect(doc.crop) : { x: 0, y: 0 }
        const cx = r.x - off.x
        const cy = r.y - off.y
        ctx.save()
        // Neutral black at 45% per PRD-002 UX-VIS.1 — the dim sits over the
        // user's own image, so it must not tint it toward either theme.
        ctx.fillStyle = 'rgba(0,0,0,0.45)'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.clearRect(cx, cy, r.width, r.height)
        if (imageRef.current) {
          ctx.drawImage(imageRef.current, r.x, r.y, r.width, r.height, cx, cy, r.width, r.height)
        }
        ctx.strokeStyle = cssVar('--color-accent', '#5a97ff')
        ctx.lineWidth = 2 / zoom
        ctx.strokeRect(cx, cy, r.width, r.height)
        ctx.restore()
      }
    }
  }, [doc, preview, selectedId, cropDraft, item.width, item.height, zoom, renumber])

  useEffect(() => {
    if (!loading && !loadError) redraw()
  }, [redraw, loading, loadError])

  const undo = useCallback(() => {
    setHist((h) =>
      h.past.length === 0
        ? h
        : {
            past: h.past.slice(0, -1),
            present: h.past[h.past.length - 1],
            future: [h.present, ...h.future]
          }
    )
    setDirty(true)
  }, [])

  const redo = useCallback(() => {
    setHist((h) =>
      h.future.length === 0
        ? h
        : { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) }
    )
    setDirty(true)
  }, [])

  /* ---------------- pointer → image coords ---------------- */
  const toImage = useCallback(
    (e: React.PointerEvent): { x: number; y: number } => {
      const canvas = canvasRef.current!
      const box = canvas.getBoundingClientRect()
      const off = doc.crop ? normalizeRect(doc.crop) : { x: 0, y: 0 }
      return {
        x: ((e.clientX - box.left) / box.width) * canvas.width + off.x,
        y: ((e.clientY - box.top) / box.height) * canvas.height + off.y
      }
    },
    [doc.crop]
  )

  /* ---------------- FR-ANN.4 / UX-ANN.5 auto-contrast ---------------- */
  /**
   * Measures the pixels a text callout will sit on and picks a fill that clears
   * WCAG AA against them.
   *
   * Samples the *composited* canvas rather than the pristine image on purpose:
   * what the text has to be readable against is whatever is actually beneath
   * it, including a highlight wash or a redaction placed earlier.
   */
  const measureContrast = useCallback(
    (x: number, y: number, text: string, fontSize: number): ContrastChoice | null => {
      const canvas = canvasRef.current
      const ctx = canvas?.getContext('2d')
      if (!canvas || !ctx) return null

      ctx.save()
      ctx.font = `600 ${fontSize}px 'Segoe UI', system-ui, sans-serif`
      const lines = text.split('\n')
      const textWidth = Math.max(fontSize, ...lines.map((l) => ctx.measureText(l).width))
      ctx.restore()

      const off = doc.crop ? normalizeRect(doc.crop) : { x: 0, y: 0 }
      const sx = Math.max(0, Math.floor(x - off.x))
      const sy = Math.max(0, Math.floor(y - off.y))
      if (sx >= canvas.width || sy >= canvas.height) return null
      const sw = Math.max(1, Math.min(Math.ceil(textWidth), canvas.width - sx))
      const sh = Math.max(1, Math.min(Math.ceil(lines.length * fontSize * 1.3), canvas.height - sy))

      let pixels: ImageData
      try {
        pixels = ctx.getImageData(sx, sy, sw, sh)
      } catch {
        // The only way this throws is a tainted canvas (SecurityError). The
        // editor loads its image over IPC as a same-origin blob precisely so
        // that cannot happen, but if it ever does, the correct behaviour is to
        // leave the user's chosen colour alone rather than to fail the edit.
        return null
      }

      const mean = averageRgb(pixels.data)
      if (!mean) return null
      return pickTextColor(mean, fontSize, luminanceExtremes(pixels.data))
    },
    [doc.crop]
  )

  const makeShape = useCallback(
    (t: ToolId, p: { x: number; y: number }): Shape | null => {
      const base = {
        id: uid(),
        x: p.x,
        y: p.y,
        width: 0,
        height: 0,
        color,
        strokeWidth: stroke
      }
      switch (t) {
        case 'text':
          return { ...base, kind: 'text', text: '', fontSize: Math.max(16, stroke * 6) }
        case 'step':
          return { ...base, kind: 'step' }
        case 'freehand':
          return { ...base, kind: 'freehand', points: [p] }
        case 'blur':
          return { ...base, kind: 'blur', mode: 'blur', intensity }
        case 'pixelate':
          return { ...base, kind: 'blur', mode: 'pixelate', intensity }
        case 'redact':
          return { ...base, kind: 'redact', mode: 'solid' }
        case 'spotlight':
          return { ...base, kind: 'spotlight', dim }
        case 'magnify':
          return { ...base, kind: 'magnify', factor: magFactor }
        case 'arrow':
        case 'rect':
        case 'ellipse':
        case 'line':
        case 'highlight':
          return { ...base, kind: t }
        case 'select':
        case 'crop':
          return null
        default: {
          const unhandled: never = t
          throw new Error(`unhandled tool: ${String(unhandled)}`)
        }
      }
    },
    [color, stroke, intensity, dim, magFactor]
  )

  const onPointerDown = (e: React.PointerEvent): void => {
    if (isVideo || loading || loadError) return
    const p = toImage(e)
    ;(e.target as Element).setPointerCapture?.(e.pointerId)

    if (tool === 'select') {
      // Topmost shape wins, matching what the user sees.
      const hit = [...doc.shapes].reverse().find((s) => hitTest(s, p.x, p.y))
      setSelectedId(hit?.id ?? null)
      // Snapshot the pre-move document so the move itself is undoable.
      if (hit) draggingRef.current = { start: p, shape: hit, before: doc }
      return
    }

    if (tool === 'crop') {
      draggingRef.current = { start: p, shape: null }
      setCropDraft({ x: p.x, y: p.y, width: 0, height: 0 })
      return
    }

    if (tool === 'text') {
      setTextDraft({ x: p.x, y: p.y, value: '' })
      return
    }

    if (tool === 'step') {
      const shape = makeShape('step', p)
      if (shape) commit({ ...doc, shapes: [...doc.shapes, shape] })
      return
    }

    const created = makeShape(tool, p)
    if (!created) return
    draggingRef.current = { start: p, shape: created }
    setPreview(created)
  }

  const onPointerMove = (e: React.PointerEvent): void => {
    const drag = draggingRef.current
    if (!drag) return
    const p = toImage(e)

    if (tool === 'crop') {
      setCropDraft({ x: drag.start.x, y: drag.start.y, width: p.x - drag.start.x, height: p.y - drag.start.y })
      return
    }

    if (tool === 'select' && drag.shape) {
      const dx = p.x - drag.start.x
      const dy = p.y - drag.start.y
      setPresent((d) => ({
        ...d,
        shapes: d.shapes.map((s) =>
          // translateShape, not an inline {...s, x, y}: freehand carries its
          // geometry in `points`, and moving only the bbox would leave the
          // stroke behind while its selection ring walked away.
          s.id === drag.shape!.id ? translateShape(drag.shape!, dx, dy) : s
        )
      }))
      return
    }

    if (!drag.shape) return

    if (drag.shape.kind === 'freehand') {
      setPreview((prev) => {
        const cur = (prev && prev.kind === 'freehand' ? prev : drag.shape) as FreehandShape
        const last = cur.points[cur.points.length - 1]
        // Thin the sample stream: a raw pointermove firehose bloats the
        // document and the undo snapshots for no visible gain.
        if (last && Math.hypot(p.x - last.x, p.y - last.y) < FREEHAND_MIN_STEP) return cur
        const points = [...cur.points, p]
        // The bbox is what hit-testing and the selection ring read, so it has
        // to stay in step with the points as they are added.
        const bb = bboxOfPoints(points)
        return { ...cur, points, x: bb.x, y: bb.y, width: bb.width, height: bb.height }
      })
      return
    }

    setPreview({ ...drag.shape, width: p.x - drag.start.x, height: p.y - drag.start.y })
  }

  const onPointerUp = (): void => {
    const drag = draggingRef.current
    draggingRef.current = null

    if (tool === 'crop' && cropDraft) {
      const r = normalizeRect(cropDraft)
      setCropDraft(null)
      if (r.width > 8 && r.height > 8) {
        commit({ ...doc, crop: r })
        setTool('select')
      }
      return
    }

    if (tool === 'select') {
      // Only record a history entry if the shape actually moved, so a plain
      // click to select doesn't pollute the undo stack.
      if (drag?.shape && drag.before) {
        const moved = drag.before.shapes.find((s) => s.id === drag.shape!.id)
        const now = doc.shapes.find((s) => s.id === drag.shape!.id)
        if (moved && now && (moved.x !== now.x || moved.y !== now.y)) pushHistory(drag.before)
      }
      return
    }

    if (preview) {
      if (preview.kind === 'freehand') {
        // A stroke is real once it has a second point; its bbox may legitimately
        // be near-zero (a short vertical tick), so the extent test below would
        // discard perfectly deliberate marks.
        if (preview.points.length >= 2) commit({ ...doc, shapes: [...doc.shapes, preview] })
      } else {
        const r = normalizeRect(preview)
        // Discard accidental click-sized shapes.
        if (r.width > 3 || r.height > 3) commit({ ...doc, shapes: [...doc.shapes, preview] })
      }
      setPreview(null)
    }
  }

  const commitText = (): void => {
    if (!textDraft) return
    const value = textDraft.value.trim()
    if (value) {
      const fontSize = Math.max(16, stroke * 6)
      const choice = autoContrast ? measureContrast(textDraft.x, textDraft.y, value, fontSize) : null
      const shape: TextShape = {
        id: uid(),
        kind: 'text',
        x: textDraft.x,
        y: textDraft.y,
        width: 0,
        height: 0,
        color: choice ? choice.color : color,
        strokeWidth: stroke,
        text: value,
        fontSize,
        autoContrast: choice !== null,
        contrastRatio: choice?.worstRatio
      }
      commit({ ...doc, shapes: [...doc.shapes, shape] })
      if (choice) {
        setAnnouncement(
          choice.meetsAA
            ? `Text colour set automatically for contrast, ${formatRatio(choice.worstRatio)}.`
            : `Text placed at ${formatRatio(choice.worstRatio)} contrast, below the ${formatRatio(choice.required)} minimum. Move it or change its colour.`
        )
      }
    }
    setTextDraft(null)
  }

  /** Re-runs the contrast check for the selected callout, or hands it back to the user. */
  const setSelectedTextContrast = useCallback(
    (auto: boolean) => {
      const target = doc.shapes.find((s) => s.id === selectedId)
      if (!target || target.kind !== 'text') return
      if (!auto) {
        commit({
          ...doc,
          shapes: doc.shapes.map((s) =>
            s.id === target.id ? { ...s, color, autoContrast: false, contrastRatio: undefined } : s
          )
        })
        setAnnouncement('Text colour is now yours to set.')
        return
      }
      const choice = measureContrast(target.x, target.y, target.text, target.fontSize)
      if (!choice) return
      commit({
        ...doc,
        shapes: doc.shapes.map((s) =>
          s.id === target.id
            ? { ...s, color: choice.color, autoContrast: true, contrastRatio: choice.worstRatio }
            : s
        )
      })
      setAnnouncement(`Text colour set automatically for contrast, ${formatRatio(choice.worstRatio)}.`)
    },
    [doc, selectedId, color, commit, measureContrast]
  )

  const removeShape = useCallback(
    (id: string) => {
      const target = doc.shapes.find((s) => s.id === id)
      if (!target) return
      // Snapshot the numbers the badges are showing right now. After the delete
      // they are derived afresh, and the difference between the two is exactly
      // what UX-ANN.2 wants the user to see happen.
      const before = deriveStepIndices(doc.shapes)
      const next = { ...doc, shapes: doc.shapes.filter((s) => s.id !== id) }
      commit(next)
      if (selectedId === id) setSelectedId(null)
      if (target.kind === 'step') {
        const after = deriveStepIndices(next.shapes)
        const changed = Object.keys(after).some((k) => after[k] !== before[k])
        if (changed) {
          startRenumber(before)
          const total = Object.keys(after).length
          setAnnouncement(
            `Step badge removed. Remaining badges renumbered; ${total} ${total === 1 ? 'badge' : 'badges'} now.`
          )
        }
      }
    },
    [doc, commit, selectedId, startRenumber]
  )

  const deleteSelected = useCallback(() => {
    if (!selectedId) return
    removeShape(selectedId)
  }, [selectedId, removeShape])

  /* ---------------- flatten for save/export ---------------- */
  const flatten = useCallback(async (type: 'image/png' | 'image/jpeg'): Promise<Uint8Array> => {
    const img = imageRef.current
    if (!img) throw new Error('Image not loaded')
    const out = document.createElement('canvas')
    // A fresh canvas re-rendered from the pristine source, with no renumber
    // animation and no selection chrome. This is what makes FR-ANN.3 hold: the
    // redacted region is painted over during this render, so the original
    // values are never present in the bitmap that gets encoded.
    renderDocument(out, img, { width: item.width, height: item.height }, doc)
    const blob = await new Promise<Blob | null>((r) => out.toBlob(r, type, 0.92))
    if (!blob) throw new Error('Could not encode image')
    return new Uint8Array(await blob.arrayBuffer())
  }, [doc, item.width, item.height])

  const save = useCallback(async () => {
    const res = await window.api.saveAnnotations(item.id, doc)
    if (!res.ok) {
      notify(res.error, 'err')
      return
    }
    setDirty(false)
    onSaved(res.value)
    notify('Saved to library')
  }, [item.id, doc, notify, onSaved])

  const copy = useCallback(async () => {
    try {
      const bytes = await flatten('image/png')
      const res = await window.api.copyImageToClipboard(bytes)
      notify(res.ok ? 'Copied to clipboard' : res.error, res.ok ? 'ok' : 'err')
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'err')
    }
  }, [flatten, notify])

  const exportAs = useCallback(
    async (format: 'png' | 'jpg' | 'webm') => {
      try {
        let bytes: Uint8Array
        if (format === 'webm') {
          notify('Use the library’s Export action for recordings', 'err')
          return
        }
        bytes = await flatten(format === 'jpg' ? 'image/jpeg' : 'image/png')
        const res = await window.api.exportAs({ itemId: item.id, format, data: bytes })
        if (!res.ok) notify(res.error, 'err')
        else if (res.value) notify(`Exported to ${res.value}`)
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), 'err')
      }
    },
    [flatten, item.id, notify]
  )

  const requestClose = useCallback(() => {
    if (dirty) setConfirmClose('editor')
    else onClose()
  }, [dirty, onClose])

  /*
   * The window's own close (X, Alt+F4, quit) asks too. Main holds that close
   * while this reports unsaved changes and asks for the same dialog; Discard
   * then lets the window close.
   */
  useEffect(() => {
    window.api.setUnsavedChanges(dirty)
  }, [dirty])
  useEffect(() => {
    const off = window.api.onCloseRequested(() => setConfirmClose('window'))
    return () => {
      off()
      window.api.setUnsavedChanges(false)
    }
  }, [])

  /* ---------------- keyboard ---------------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // A key a dialog already handled (its Escape) is spent, and while one asks a
      // question no editor key may change the image behind it.
      if (e.defaultPrevented) return
      if (confirmClose || revertTarget) {
        if (e.ctrlKey || e.metaKey) e.preventDefault()
        return
      }
      const target = e.target as HTMLElement
      // Bare-key tool shortcuts must not fire while the user is typing.
      const typing =
        target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable

      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase()
        if (k === 'z' && !e.shiftKey) {
          e.preventDefault()
          undo()
        } else if ((k === 'z' && e.shiftKey) || k === 'y') {
          e.preventDefault()
          redo()
        } else if (k === 's') {
          e.preventDefault()
          void save()
        } else if (k === 'c' && !typing) {
          e.preventDefault()
          void copy()
        } else if (k === 'e' && e.shiftKey) {
          e.preventDefault()
          void exportAs('png')
        } else if (k === 'w') {
          e.preventDefault()
          requestClose()
        } else if (k === '0') {
          e.preventDefault()
          setZoom(1)
        } else if (k === '=' || k === '+') {
          e.preventDefault()
          setZoom((z) => Math.min(4, z * 1.2))
        } else if (k === '-') {
          e.preventDefault()
          setZoom((z) => Math.max(0.1, z / 1.2))
        }
        return
      }

      if (typing) return

      if (e.key === 'Escape') {
        if (textDraft) setTextDraft(null)
        else if (redactionPanelOpen) setRedactionPanelOpen(false)
        else if (selectedId) setSelectedId(null)
        else requestClose()
        return
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        deleteSelected()
        return
      }
      if (e.key === '[') setStroke((s) => Math.max(1, s - 1))
      if (e.key === ']') setStroke((s) => Math.min(40, s + 1))

      const digit = Number(e.key)
      if (digit >= 1 && digit <= 8) {
        setColor(SWATCHES[digit - 1])
        return
      }
      const match = toolForKey(e.key)
      if (match) setTool(match)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    undo,
    redo,
    save,
    copy,
    exportAs,
    requestClose,
    deleteSelected,
    selectedId,
    textDraft,
    confirmClose,
    revertTarget,
    redactionPanelOpen
  ])

  const displaySize = useMemo(() => {
    const c = doc.crop ? normalizeRect(doc.crop) : null
    return { width: c ? c.width : item.width, height: c ? c.height : item.height }
  }, [doc.crop, item.width, item.height])

  const selectedShape = useMemo(
    () => doc.shapes.find((s) => s.id === selectedId) ?? null,
    [doc.shapes, selectedId]
  )

  /* ---------------- render ---------------- */
  return (
    <div className="flex h-full flex-col bg-surface-0">
      {/*
       * UX-A11Y.8 — one polite live region for outcomes a sighted user reads
       * off the canvas: the renumber, the contrast decision, the auto-redaction
       * count. Visually hidden, never focusable.
       */}
      <div aria-live="polite" role="status" className="sr-only">
        {announcement}
      </div>

      {/* header */}
      <header className="flex shrink-0 items-center gap-2 border-b border-border bg-surface-1 px-3 py-2">
        <Button variant="subtle" onClick={requestClose} title="Close (Ctrl+W)">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M19 12H5M12 19l-7-7 7-7" />
          </svg>
          Library
        </Button>
        <div className="mx-2 h-5 w-px bg-surface-3" />
        <h1 className="truncate text-sm font-semibold text-text-primary">{item.name}</h1>
        {dirty && <span className="rounded bg-warning-surface px-2 py-0.5 text-xs text-warning">Unsaved</span>}
        <div className="flex-1" />
        <Button onClick={undo} disabled={history.length === 0} title="Undo (Ctrl+Z)">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M3 7v6h6M3 13a9 9 0 1 0 3-7.7L3 8" />
          </svg>
        </Button>
        <Button onClick={redo} disabled={future.length === 0} title="Redo (Ctrl+Shift+Z)">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M21 7v6h-6M21 13a9 9 0 1 1-3-7.7L21 8" />
          </svg>
        </Button>
        <div className="mx-1 h-5 w-px bg-surface-3" />
        <Button onClick={() => void copy()} disabled={isVideo} title="Copy (Ctrl+C)">
          Copy
        </Button>
        <Button onClick={() => void exportAs('png')} disabled={isVideo} title="Export (Ctrl+Shift+E)">
          Export
        </Button>
        <Button variant="primary" onClick={() => void save()} disabled={!dirty} title="Save (Ctrl+S)">
          Save
        </Button>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* tool rail */}
        {!isVideo && (
          <nav
            aria-label="Annotation tools"
            className="flex w-14 shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-border bg-surface-1 py-2"
          >
            {TOOLS.map((t) => (
              <button
                key={t.id}
                onClick={() => setTool(t.id)}
                /* The accessible NAME stays the bare label — short names are
                   what makes a tool rail navigable by voice and by screen
                   reader. The shortcut and the hint ride on `title`, which is
                   announced as the accessible description. */
                title={`${t.label} (${t.key}) — ${t.hint}`}
                aria-label={t.label}
                aria-pressed={tool === t.id}
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg transition-colors motion-tool ${
                  tool === t.id
                    ? /* UX-ANN.4: the redaction tool never shares the decorative
                         tools' active styling — the affordance itself has to say
                         "this is the security one". */
                      t.id === 'redact'
                      ? 'bg-danger-fill text-white ring-2 ring-danger'
                      : 'bg-accent text-accent-fg'
                    : t.id === 'redact'
                      ? 'text-danger hover:bg-danger-surface'
                      : 'text-text-secondary hover:bg-surface-3 hover:text-text-primary'
                }`}
              >
                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  {TOOL_ICONS[t.id]}
                </svg>
              </button>
            ))}
          </nav>
        )}

        {/* canvas */}
        <main className="relative min-w-0 flex-1 overflow-auto bg-surface-0 p-8" ref={wrapRef}>
          {loading && (
            <div className="flex h-full items-center justify-center">
              <Spinner label="Loading capture…" />
            </div>
          )}

          {loadError && (
            <div className="flex h-full items-center justify-center text-center">
              <div>
                <p className="text-base font-semibold text-text-primary">{loadError}</p>
                <p className="mt-2 text-sm text-text-secondary">
                  The file may have been moved or deleted outside the app.
                </p>
              </div>
            </div>
          )}

          {isVideo && !loading && (
            <div className="flex h-full items-center justify-center">
              <video
                src={`capture://asset/${item.id}`}
                controls
                className="max-h-full max-w-full rounded-lg ring-1 ring-border-strong"
              />
            </div>
          )}

          {!isVideo && !loading && !loadError && (
            <div className="flex min-h-full items-center justify-center">
              <div className="relative">
                <canvas
                  ref={canvasRef}
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  onPointerUp={onPointerUp}
                  tabIndex={0}
                  aria-label="Annotation canvas"
                  style={{
                    width: displaySize.width * zoom,
                    height: displaySize.height * zoom,
                    cursor: tool === 'select' ? 'default' : 'crosshair'
                  }}
                  className="rounded-lg bg-surface-0 shadow-2xl ring-1 ring-border-strong"
                />
                {textDraft && (
                  <textarea
                    autoFocus
                    value={textDraft.value}
                    onChange={(e) => setTextDraft({ ...textDraft, value: e.target.value })}
                    onBlur={commitText}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault()
                        commitText()
                      }
                      if (e.key === 'Escape') {
                        e.preventDefault()
                        setTextDraft(null)
                      }
                    }}
                    style={{
                      left: (textDraft.x - (doc.crop ? normalizeRect(doc.crop).x : 0)) * zoom,
                      top: (textDraft.y - (doc.crop ? normalizeRect(doc.crop).y : 0)) * zoom,
                      color,
                      fontSize: Math.max(16, stroke * 6) * zoom
                    }}
                    className="absolute min-w-[8ch] resize-none rounded border border-accent-hover bg-scrim/80 px-1 font-semibold outline-none"
                    rows={1}
                    placeholder="Type…"
                  />
                )}
              </div>
            </div>
          )}

          {/* ---- UX-ANN.3: pre-redaction chip, list, and states ---- */}
          {!isVideo && !loading && !loadError && (
            <div className="pointer-events-none absolute left-8 top-8 flex max-w-sm flex-col gap-2">
              {/*
               * The loading indicator is gated on DETECTOR_AVAILABLE, not on the
               * promise: with no detector behind the seam this would otherwise
               * flash "Checking…" on every open for a call that can only ever
               * return []. The state is implemented and becomes visible the
               * moment a detector is wired in — see lib/detect.ts.
               */}
              {DETECTOR_AVAILABLE && detection.status === 'loading' && (
                <div className="pointer-events-auto flex items-center gap-2 rounded-full bg-surface-2 px-3 py-1.5 text-xs text-text-secondary shadow-lg ring-1 ring-border-strong">
                  <span
                    aria-hidden="true"
                    className="h-3 w-3 motion-spin animate-spin rounded-full border-2 border-border border-t-accent-hover"
                  />
                  Checking for sensitive content…
                </div>
              )}

              {detection.status === 'error' && (
                <div
                  role="alert"
                  className="pointer-events-auto rounded-xl bg-danger-surface px-3 py-2 text-xs text-danger shadow-lg ring-1 ring-danger/50"
                >
                  <p className="font-semibold">Couldn’t check this capture for sensitive content.</p>
                  <p className="mt-1">
                    Nothing was redacted automatically. Review the image yourself before sharing it.
                  </p>
                </div>
              )}

              {autoRedactions.length > 0 && (
                <>
                  <button
                    onClick={() => setRedactionPanelOpen((v) => !v)}
                    aria-expanded={redactionPanelOpen}
                    className="pointer-events-auto flex min-h-9 items-center gap-2 self-start rounded-full bg-danger-surface px-3 py-1.5 text-xs font-semibold text-danger shadow-lg ring-1 ring-danger/50 transition-colors motion-tool hover:bg-danger-surface/80"
                  >
                    {/* UX-A11Y.4: the shield glyph carries the meaning alongside
                        the colour, and matches what is drawn on the canvas. */}
                    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M12 3 5 6v6c0 4 3 7 7 9 4-2 7-5 7-9V6l-7-3Z" />
                      <path d="m9 12 2 2 4-4" />
                    </svg>
                    {redactionChipLabel(autoRedactions.length)}
                  </button>

                  {redactionPanelOpen && (
                    <div className="pointer-events-auto surface motion-panel rounded-xl p-3 shadow-2xl">
                      <h2 className="text-xs font-semibold text-text-primary">
                        Redacted before you saw it
                      </h2>
                      <p className="mt-1 text-xs leading-relaxed text-text-secondary">
                        These regions are covered in anything you export or copy. Reverting one puts
                        it back in the image.
                      </p>
                      <ul className="mt-3 flex flex-col gap-1">
                        {autoRedactions.map((r) => (
                          <li
                            key={r.id}
                            className="flex items-center gap-2 rounded-lg bg-surface-2 px-2 py-1.5"
                          >
                            <span className="flex-1 truncate text-xs text-text-primary">
                              {r.auto.label}
                            </span>
                            <span className="font-mono text-[11px] text-text-secondary">
                              {Math.round(r.auto.confidence * 100)}%
                            </span>
                            <Button variant="subtle" onClick={() => setRevertTarget(r)}>
                              Revert
                            </Button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </main>
      </div>

      {/*
       * Toasts are anchored to the top edge of the properties bar (`bottom-full`
       * on an absolute child of this relative wrapper), so they stack upward
       * over the canvas and can never cover the controls below. `pointer-events-
       * none` on the wrapper keeps the strip of canvas behind them clickable;
       * Toast itself re-enables events on the card.
       */}
      <div className="relative shrink-0">
        <div className="pointer-events-none absolute bottom-full right-4 mb-3 flex justify-end">
          {toastSlot}
        </div>

        {/* properties bar */}
        {!isVideo && (
          <footer className="flex shrink-0 flex-wrap items-center gap-4 border-t border-border bg-surface-1 px-4 py-2">
          <div className="flex items-center gap-1.5" role="group" aria-label="Color">
            {SWATCHES.map((c, i) => (
              <button
                key={c}
                onClick={() => setColor(c)}
                aria-label={`Color ${i + 1}`}
                aria-pressed={color === c}
                title={`Color ${i + 1}`}
                className={`flex h-8 w-8 items-center justify-center rounded-full ${
                  color === c ? 'ring-2 ring-accent-hover ring-offset-2 ring-offset-surface-1' : ''
                }`}
              >
                <span
                  className="h-5 w-5 rounded-full ring-1 ring-border-strong"
                  style={{ backgroundColor: c }}
                />
              </button>
            ))}
          </div>

          <div className="h-5 w-px bg-surface-3" />

          <label className="flex items-center gap-2 text-xs text-text-secondary">
            Stroke
            <input
              type="range"
              min={1}
              max={40}
              value={stroke}
              onChange={(e) => setStroke(Number(e.target.value))}
              className="w-28 accent-[var(--color-accent)]"
              aria-label="Stroke width"
            />
            <span className="w-6 font-mono text-text-primary">{stroke}</span>
          </label>

          {/* Contextual, per-tool parameters. */}
          {(tool === 'blur' || tool === 'pixelate') && (
            <label className="flex items-center gap-2 text-xs text-text-secondary">
              Strength
              <input
                type="range"
                min={2}
                max={40}
                value={intensity}
                onChange={(e) => setIntensity(Number(e.target.value))}
                className="w-24 accent-[var(--color-accent)]"
                aria-label="Blur strength"
              />
              <span className="w-6 font-mono text-text-primary">{intensity}</span>
            </label>
          )}

          {/*
            * Redaction has one mode, and the copy says what it does rather than
            * offering a choice between a real one and two that only look like
            * it. Blur and pixelate are on their own tools, labelled decorative.
            */}
          {tool === 'redact' && (
            <p className="flex items-center gap-2 text-xs text-danger">
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M12 3 5 6v6c0 4 3 7 7 9 4-2 7-5 7-9V6l-7-3Z" />
                <path d="m9 12 2 2 4-4" />
              </svg>
              Drag over anything that must not leave this machine. The pixels are
              replaced, not transformed — they are gone from anything you export or copy.
            </p>
          )}

          {tool === 'spotlight' && (
            <label className="flex items-center gap-2 text-xs text-text-secondary">
              Dim
              <input
                type="range"
                min={10}
                max={90}
                value={Math.round(dim * 100)}
                onChange={(e) => setDim(Number(e.target.value) / 100)}
                className="w-24 accent-[var(--color-accent)]"
                aria-label="Spotlight dim amount"
              />
              <span className="w-9 font-mono text-text-primary">{Math.round(dim * 100)}%</span>
            </label>
          )}

          {tool === 'magnify' && (
            <label className="flex items-center gap-2 text-xs text-text-secondary">
              Zoom
              <input
                type="range"
                min={12}
                max={50}
                value={Math.round(magFactor * 10)}
                onChange={(e) => setMagFactor(Number(e.target.value) / 10)}
                className="w-24 accent-[var(--color-accent)]"
                aria-label="Magnifier factor"
              />
              <span className="w-9 font-mono text-text-primary">{magFactor.toFixed(1)}×</span>
            </label>
          )}

          {tool === 'text' && (
            <label className="flex items-center gap-2 text-xs text-text-secondary">
              <input
                type="checkbox"
                checked={autoContrast}
                onChange={(e) => setAutoContrast(e.target.checked)}
                className="h-4 w-4 accent-[var(--color-accent)]"
              />
              Pick a readable colour for me
            </label>
          )}

          {/* FR-ANN.4 / UX-ANN.5 — the choice is visible and overridable. */}
          {selectedShape?.kind === 'text' && (
            <div className="flex items-center gap-2 text-xs">
              {selectedShape.autoContrast ? (
                <>
                  <span
                    className={
                      selectedShape.contrastRatio !== undefined && selectedShape.contrastRatio < 4.5
                        ? 'text-warning'
                        : 'text-text-secondary'
                    }
                  >
                    Colour chosen for contrast
                    {selectedShape.contrastRatio !== undefined
                      ? ` (${formatRatio(selectedShape.contrastRatio)})`
                      : ''}
                  </span>
                  <Button variant="subtle" onClick={() => setSelectedTextContrast(false)}>
                    Use my colour
                  </Button>
                </>
              ) : (
                <>
                  <span className="text-text-secondary">Colour set by you</span>
                  <Button variant="subtle" onClick={() => setSelectedTextContrast(true)}>
                    Pick a readable colour
                  </Button>
                </>
              )}
            </div>
          )}

          {doc.crop && (
            <>
              <div className="h-5 w-px bg-surface-3" />
              <Button variant="subtle" onClick={() => commit({ ...doc, crop: null })}>
                Reset crop
              </Button>
            </>
          )}

          <div className="flex-1" />

          <span className="font-mono text-xs text-text-secondary">
            {Math.round(displaySize.width)} × {Math.round(displaySize.height)}
          </span>
          <div className="h-5 w-px bg-surface-3" />
          <div className="flex items-center gap-1">
            <Button variant="subtle" onClick={() => setZoom((z) => Math.max(0.1, z / 1.2))} title="Zoom out (Ctrl+-)">
              −
            </Button>
            <button
              onClick={() => setZoom(1)}
              title="Reset zoom (Ctrl+0)"
              className="min-w-14 rounded px-2 py-1 font-mono text-xs text-text-secondary hover:bg-surface-3"
            >
              {Math.round(zoom * 100)}%
            </button>
            <Button variant="subtle" onClick={() => setZoom((z) => Math.min(4, z * 1.2))} title="Zoom in (Ctrl++)">
              +
            </Button>
            </div>
          </footer>
        )}
      </div>

      {/*
       * UX-ANN.3 / PRD-002 §9 — the revert confirmation names the risk. "Are you
       * sure?" is explicitly what this must not be, so the label from the
       * detector is rendered into the sentence rather than summarised away.
       */}
      {revertTarget && (
        <Modal
          title="Put this back in the image?"
          onClose={() => setRevertTarget(null)}
          footer={
            <>
              <Button autoFocusInModal onClick={() => setRevertTarget(null)}>
                Keep it redacted
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  removeShape(revertTarget.id)
                  setAnnouncement(
                    `Redaction removed. ${revertTarget.auto?.label ?? 'The region'} is now visible.`
                  )
                  setRevertTarget(null)
                }}
              >
                Expose it
              </Button>
            </>
          }
        >
          {revertWarning(revertTarget.auto?.label ?? 'a detected region')} You can undo this with
          Ctrl+Z.
        </Modal>
      )}

      {confirmClose && (
        <Modal
          title="Discard unsaved changes?"
          onClose={() => setConfirmClose(false)}
          footer={
            <>
              <Button autoFocusInModal onClick={() => setConfirmClose(false)}>
                Keep editing
              </Button>
              <Button
                variant="danger"
                onClick={confirmClose === 'window' ? () => window.api.confirmWindowClose() : onClose}
              >
                Discard
              </Button>
            </>
          }
        >
          Your annotations on <strong className="text-text-primary">{item.name}</strong> haven&apos;t been
          saved. Discarding closes {confirmClose === 'window' ? 'the window' : 'the editor'} and loses them.
        </Modal>
      )}
    </div>
  )
}
