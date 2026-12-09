import type { ClientModule, SvgProps } from 'claude-code'

import { closeArea, frameOf, pixelOf, type CardFrame } from './card.ts'

// The desktop card's Client: it draws the card's picture as the region and
// posts every click and key to the hooks module, which decides what each one
// does. The same for every card; a feature's Client module is
// `export default cardClient(build)`, `build` turning its props into the
// picture. It runs on the drawing thread.

// What every card's props carry.
export type CardProps = {
  // Lit (in color, open); faded at rest.
  isActive: boolean
  // When the hooks module drew it, so motion carries on across a redraw made here.
  now: number
}

// How the picture is drawn now, as seen here.
export type CardView = {
  // Lit: by the hooks module, or by a press here ahead of its answer.
  isLit: boolean
  // The pointer is over the ×.
  hoverClose: boolean
  // The pointer is over the feature's optional action target.
  hoverAction?: boolean
  // Milliseconds since the hooks module drew: clocks move on by this.
  gone: number
  // The region's width in cells, 0 before it is known.
  columns: number
}

export type CardPicture = { svg: string; alt: string; frame: CardFrame; action?: { x0: number; x1: number; y0: number; y1: number } }

type Local = {
  // When a press lit the card here, ahead of the hooks module's answer.
  litAt?: number
  hoverClose?: boolean
  hoverAction?: boolean
}

// How long a press lights the card here before the hooks module must agree.
const LIT_MS = 3000

// The widest an Svg may be drawn (the engine's bound).
const SVG_MAX_PX = 4096

export const cardClient = <P extends CardProps>(build: (props: P, view: CardView) => CardPicture): ClientModule<P, Local> => {
  // The last picture's frame, for the pointer.
  let shown: CardPicture | undefined
  // When the hooks module's picture last changed (its own clock reading, and ours then).
  const seen = { now: -1, at: 0 }
  // The region's size last reported to the hooks module. Kept out of the
  // instance's state: a size that moves while the desktop lays out the frame
  // would set state on every render, and the engine unmounts a render loop.
  let posted = ''

  return (props, surface) => {
    const { Box } = surface.elements
    const local: Local = surface.state ?? {}

    const size = `${surface.columns}x${surface.rows}`
    if (surface.columns > 0 && size !== posted) {
      posted = size
      surface.post({ act: 'size', columns: surface.columns, rows: surface.rows })
    }

    surface.onPointer(event => {
      // Hover controls light here at once; only a change redraws.
      if (event.type === 'move' || event.type === 'enter' || event.type === 'leave') {
        const s = surface.state ?? local
        let hover = false
        let hoverAction = false
        if (shown && event.type !== 'leave' && surface.columns > 0) {
          const { px, py } = pixelOf(shown.frame, event.x, event.y, surface.columns, surface.rows)
          const a = closeArea(shown.frame)
          hover = px >= a.x0 && px <= a.x1 && py >= a.y0 && py <= a.y1
          const action = shown.action
          hoverAction = !!action && px >= action.x0 && px <= action.x1 && py >= action.y0 && py <= action.y1
        }
        if (hover !== !!s.hoverClose || hoverAction !== !!s.hoverAction) surface.setState({ ...s, hoverClose: hover, hoverAction })
      }
      if (event.type === 'enter' || event.type === 'leave') surface.post({ act: event.type })
      if (event.type !== 'down') return
      // Light the picture at once; the hooks module's own redraw follows.
      if (!props.isActive) surface.setState({ ...(surface.state ?? local), litAt: Date.now() })
      surface.post({ act: 'pointer', button: event.button ?? 'left', x: event.x, y: event.y, columns: surface.columns, rows: surface.rows })
    })

    surface.onKey(event => {
      surface.post({ act: 'key', key: event.key })
    })

    // Once the hooks module has lit it too, its word holds: it may fade it again.
    if (props.isActive && local.litAt !== undefined) surface.setState({ ...local, litAt: undefined })
    if (props.now !== seen.now) {
      seen.now = props.now
      seen.at = Date.now()
    }
    const picture = build(props, {
      isLit: props.isActive || (local.litAt !== undefined && Date.now() - local.litAt < LIT_MS),
      hoverClose: !!local.hoverClose,
      hoverAction: !!local.hoverAction,
      gone: Date.now() - seen.at,
      columns: surface.columns,
    })
    shown = picture
    const { width, height } = frameOf(picture.frame)
    // Svg is not in the region's element table, so it is named by its tag.
    // Over the desktop's card the picture asks for the widest an Svg may be:
    // the desktop caps it at the slot (max-width: 100%), so it takes the slot's
    // own width whatever the app's font or text size. The desktop draws it as a plain
    // image (Claude Code 2.1.337+): it must not embed a font (the desktop then shows
    // the alt text), so the picture names system fonts.
    const svg: SvgProps = { source: picture.svg, alt: picture.alt, width: picture.frame.card ? SVG_MAX_PX : width, height }

    // The picture is the region, so a click anywhere on it reaches here.
    return <Box width="100%">{h('Svg', svg)}</Box>
  }
}
