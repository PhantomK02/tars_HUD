// @ts-nocheck -- canvas drawing, loosely typed on purpose.
// Animated core: a rotating point-lattice sphere wrapped in segmented orbit rings. It reacts to TARS's state
// (idle, listening, thinking, speaking), to the voice level and to the mouse.
// While systems work, the core shrinks and the work flow orbits it: systems on the inner orbit, their agents on
// the outer one, joined by curves a light pulse runs along.
import { iconPath } from '@/lib/icons'
import { agentKey, isLive, nodeState, sysKey, type FlowData } from '@/lib/useFlow'

export type CoreState = 'idle' | 'listening' | 'thinking' | 'speaking'
export type CoreHit = { key: string; label: string; detail: string; x: number; y: number }
export type Core = {
  set(s: CoreState): void
  level(x: number): void
  flow(f: FlowData): void
  hit(x: number, y: number): CoreHit | null
  pointer(x: number | null, y?: number): void
  stop(): void
}

const FLOW = [255, 181, 71] // the core's "thinking" amber
const PALETTE = {
  idle: { main: [64, 224, 208], glow: 0.35, spin: 0.12, jitter: 0.02 },
  listening: { main: [109, 255, 168], glow: 0.7, spin: 0.25, jitter: 0.05 },
  thinking: { main: [255, 181, 71], glow: 0.6, spin: 0.9, jitter: 0.04 },
  speaking: { main: [138, 247, 255], glow: 0.8, spin: 0.35, jitter: 0.12 },
}
const icons = new Map<string, Path2D>()
const icon = (name) => {
  if (!icons.has(name)) icons.set(name, new Path2D(iconPath(name)))
  return icons.get(name)
}

export function startCore(canvas: HTMLCanvasElement): Core {
  const ctx = canvas.getContext('2d')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches

  let flowData: FlowData | null = null
  let flowK = 0 // 0 folded into the core, 1 fully deployed
  const vis: Record<string, number> = {} // per-node visibility, eased
  let drawn: { key: string; label: string; x: number; y: number; r: number; a: number }[] = []

  // Fibonacci sphere points
  const N = 340
  const pts = []
  const golden = Math.PI * (3 - Math.sqrt(5))
  for (let i = 0; i < N; i++) {
    const y = 1 - (i / (N - 1)) * 2
    const r = Math.sqrt(1 - y * y)
    const th = golden * i
    pts.push([Math.cos(th) * r, y, Math.sin(th) * r, Math.random() * Math.PI * 2])
  }

  let state = 'idle'
  let col = PALETTE.idle.main.slice()
  let glow = PALETTE.idle.glow, spin = PALETTE.idle.spin, jitter = PALETTE.idle.jitter
  let level = 0, levelTarget = 0
  let rot = 0, ringRot = 0
  const t0 = performance.now()
  let last = t0
  let ripples = []
  let ptr = null, hov = 0, lookX = 0, lookY = 0 // mouse: the core wakes up and leans toward the pointer

  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2)
    const { width, height } = canvas.getBoundingClientRect()
    canvas.width = Math.max(1, width * dpr)
    canvas.height = Math.max(1, height * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  }
  const ro = new ResizeObserver(resize)
  ro.observe(canvas)
  resize()

  const lerp = (a, b, k) => a + (b - a) * k
  const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000)
    const fdt = Math.min(1, (now - last) / 1000) // real time, so the flow keeps pace in a throttled tab
    last = now
    const t = (now - t0) / 1000
    const p = PALETTE[state]
    const k = 1 - Math.pow(0.02, dt)
    col = col.map((v, i) => lerp(v, p.main[i], k))
    glow = lerp(glow, p.glow, k)
    spin = lerp(spin, p.spin, k)
    jitter = lerp(jitter, p.jitter, k)
    level = lerp(level, levelTarget, 1 - Math.pow(0.0005, dt))
    levelTarget *= Math.pow(0.15, dt)
    if (state === 'speaking' && Math.random() < dt * 6) levelTarget = Math.max(levelTarget, 0.35 + Math.random() * 0.5)

    const speed = reduced ? 0.15 : 1
    rot += dt * spin * speed
    ringRot += dt * (0.2 + spin * 0.8) * speed

    const w = canvas.clientWidth, h = canvas.clientHeight
    const cx = w / 2, cy = h / 2 - 8
    const R0 = Math.min(w, h) * 0.26

    // ---- flow geometry: the core shrinks to leave room for two elliptical orbits ----
    const wall = Date.now()
    const states = {}
    let anyActive = false
    if (flowData)
      for (const s of flowData.systems) {
        for (const key of [sysKey(s.id), ...s.agents.map((a) => agentKey(s.id, a.id))]) {
          states[key] = nodeState(key, flowData, wall)
          if (states[key] === 'active') anyActive = true
        }
      }
    const flowOn = !!flowData && (isLive(flowData) || anyActive)
    flowK = reduced ? (flowOn ? 1 : 0) : lerp(flowK, flowOn ? 1 : 0, 1 - Math.pow(0.0015, fdt))
    if (flowK < 0.002) flowK = 0
    const ease = flowK * flowK * (3 - 2 * flowK)
    // leave room at the edges for a node, its rotating ring, halo and label
    const ax = Math.max(60, Math.min(w / 2 - 54, R0 * 3.3))
    const ay = Math.max(50, Math.min(h / 2 - 8 - 44, R0 * 2.2))
    const fit = Math.max(0.4, Math.min(0.72, (0.58 * ax - 20) / (1.8 * R0), (0.9 * ay - 20) / (1.8 * R0)))
    const R = R0 * lerp(1, fit, ease)
    ctx.clearRect(0, 0, w, h)

    // hover: full within 1.2R of the centre, fading out by 2.4R
    const pd = ptr ? Math.hypot(ptr[0] - cx, ptr[1] - cy) : Infinity
    const hovT = ptr ? Math.max(0, Math.min(1, 2 - pd / (R * 1.2))) : 0
    const lxT = ptr ? Math.max(-1, Math.min(1, (ptr[0] - cx) / (R * 2))) * hovT : 0
    const lyT = ptr ? Math.max(-1, Math.min(1, (ptr[1] - cy) / (R * 2))) * hovT : 0
    const hk = reduced ? 1 : 1 - Math.pow(0.004, fdt)
    hov = lerp(hov, hovT, hk); lookX = lerp(lookX, lxT, hk); lookY = lerp(lookY, lyT, hk)
    const pa = ptr ? Math.atan2(ptr[1] - cy, ptr[0] - cx) : 0
    const gl = glow + hov * 0.4
    if (!reduced) { rot += dt * hov * 0.5; ringRot += dt * hov * 0.6 }
    const RR = R * (1 + hov * 0.05) // rings and ticks open up a little

    // halo
    const g = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 2.1)
    g.addColorStop(0, rgba(col, 0.18 * gl + level * 0.15))
    g.addColorStop(1, rgba(col, 0))
    ctx.fillStyle = g
    ctx.fillRect(0, 0, w, h)

    // ripples (listening / speaking)
    if ((state === 'listening' || state === 'speaking') && Math.random() < dt * (1.2 + level * 4)) ripples.push({ r: R * 1.05, a: 0.5 })
    ripples = ripples.filter((rp) => rp.a > 0.01)
    for (const rp of ripples) {
      rp.r += dt * R * 0.9
      rp.a *= Math.pow(0.25, dt)
      ctx.strokeStyle = rgba(col, rp.a)
      ctx.lineWidth = 1
      ctx.beginPath(); ctx.arc(cx, cy, rp.r, 0, Math.PI * 2); ctx.stroke()
    }

    // lattice sphere
    const yaw = rot + lookX * 0.6
    const cr = Math.cos(yaw), sr = Math.sin(yaw)
    const tilt = 0.45 + Math.sin(t * 0.3) * 0.08 - lookY * 0.4, ct = Math.cos(tilt), st = Math.sin(tilt)
    const swell = 1 + level * 0.18 + hov * 0.06
    for (const [x0, y0, z0, ph] of pts) {
      const n = 1 + Math.sin(t * 3 + ph) * jitter + Math.sin(t * 7 + ph * 2) * level * 0.08
      let x = x0 * cr - z0 * sr, z = x0 * sr + z0 * cr, y = y0
      const y2 = y * ct - z * st; z = y * st + z * ct; y = y2
      const s = R * 0.78 * n * swell
      const depth = (z + 1) / 2 // 0 back, 1 front
      const size = 0.6 + depth * 1.6
      ctx.fillStyle = rgba(col, Math.min(1, 0.15 + depth * 0.75 + hov * 0.12))
      ctx.fillRect(cx + x * s - size / 2, cy + y * s - size / 2, size, size)
    }

    // inner nucleus
    const nucleus = R * (0.16 + level * 0.08 + hov * 0.05)
    const ng = ctx.createRadialGradient(cx, cy, 0, cx, cy, nucleus * 2.2)
    ng.addColorStop(0, rgba([255, 255, 255], 0.9))
    ng.addColorStop(0.35, rgba(col, 0.7))
    ng.addColorStop(1, rgba(col, 0))
    ctx.fillStyle = ng
    ctx.beginPath(); ctx.arc(cx, cy, nucleus * 2.2, 0, Math.PI * 2); ctx.fill()

    // segmented rings
    ctx.shadowColor = rgba(col, 0.8)
    for (const ring of [
      { r: 1.12, seg: 3, gap: 0.5, w: 2, dir: 1, a: 0.85 },
      { r: 1.28, seg: 24, gap: 0.12, w: 1, dir: -0.6, a: 0.45 },
      { r: 1.42, seg: 5, gap: 0.9, w: 3, dir: 0.4, a: 0.6 },
    ]) {
      const step = (Math.PI * 2) / ring.seg
      ctx.strokeStyle = rgba(col, Math.min(1, ring.a + hov * 0.15))
      ctx.lineWidth = ring.w
      ctx.shadowBlur = 8 * gl
      for (let i = 0; i < ring.seg; i++) {
        const a0 = i * step + ringRot * ring.dir
        ctx.beginPath(); ctx.arc(cx, cy, RR * ring.r, a0, a0 + step * (1 - ring.gap)); ctx.stroke()
      }
    }
    ctx.shadowBlur = 0

    // thinking: orbiting sweep
    if (state === 'thinking') {
      const a = t * 3.2
      ctx.strokeStyle = rgba(col, 0.9)
      ctx.lineWidth = 2.5
      ctx.beginPath(); ctx.arc(cx, cy, R * 1.58, a, a + 0.9); ctx.stroke()
      ctx.beginPath(); ctx.arc(cx, cy, R * 1.58, a + Math.PI, a + Math.PI + 0.5); ctx.stroke()
    }

    // radial ticks with amplitude (spectrum-like); the ones facing the pointer reach for it
    for (let i = 0; i < 96; i++) {
      const a = (i / 96) * Math.PI * 2 - ringRot * 0.15
      const wobble = Math.abs(Math.sin(i * 0.7 + t * 5)) * level
      const near = hov * Math.pow(Math.max(0, Math.cos(a - pa)), 10)
      const len = 3 + (i % 8 === 0 ? 5 : 0) + wobble * R * 0.35 + near * R * 0.22
      const r0 = RR * 1.72
      ctx.strokeStyle = rgba(col, Math.min(1, (i % 8 === 0 ? 0.7 : 0.28 + wobble * 0.5) + near * 0.6))
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0)
      ctx.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len))
      ctx.stroke()
    }

    drawn = []
    if (flowK > 0 && flowData) drawFlow(t, fdt, cx, cy, R, ax, ay, ease, states)
    raf = requestAnimationFrame(frame)
  }

  // Point on a quadratic curve.
  const qp = (p0, c, p1, u) => [
    (1 - u) * (1 - u) * p0[0] + 2 * (1 - u) * u * c[0] + u * u * p1[0],
    (1 - u) * (1 - u) * p0[1] + 2 * (1 - u) * u * c[1] + u * u * p1[1],
  ]

  function drawFlow(t, dt, cx, cy, R, ax, ay, ease, states) {
    const nr = Math.max(11, Math.min(17, Math.min(ax, ay) * 0.12))
    const drift = reduced ? 0 : 1
    const systems = flowData.systems
    const n = systems.length || 1
    // Positions at full deployment, then pulled toward the centre by `ease` (so the flow folds into the core).
    const pos = {}, meta = {}
    const place = (key, ang, k) => {
      const x = cx + Math.cos(ang) * ax * k, y = cy + Math.sin(ang) * ay * k
      pos[key] = [cx + (x - cx) * ease, cy + (y - cy) * ease]
    }
    systems.forEach((s, i) => {
      const sa = Math.PI + (i * Math.PI * 2) / n
      const key = sysKey(s.id)
      place(key, sa + Math.sin(t * 0.25 + i) * 0.04 * drift, 0.6)
      meta[key] = { label: s.name, icon: s.icon, parent: null }
      const m = s.agents.length
      const step = Math.min(0.56, ((Math.PI * 2) / n) * 0.8 / Math.max(1, m - 1))
      s.agents.forEach((a, j) => {
        const ak = agentKey(s.id, a.id)
        place(ak, sa + (j - (m - 1) / 2) * step + Math.sin(t * 0.3 + j) * 0.025 * drift, 1)
        meta[ak] = { label: a.name, icon: a.icon, parent: key }
      })
    })
    const keys = Object.keys(pos)

    for (const key of keys) {
      const target = states[key] === 'active' ? 1 : states[key] === 'done' ? 0.38 : 0
      vis[key] = reduced ? target : lerp(vis[key] ?? 0, target, 1 - Math.pow(0.004, dt))
    }

    // orbits: two faint dashed ellipses turning slowly
    ctx.save()
    ctx.lineWidth = 1
    ctx.setLineDash([2, 7])
    for (const [k, dir] of [[0.6, 1], [1, -1]]) {
      ctx.lineDashOffset = reduced ? 0 : t * 12 * dir
      ctx.strokeStyle = rgba(FLOW, 0.14 * ease)
      ctx.beginPath(); ctx.ellipse(cx, cy, ax * k * ease, ay * k * ease, 0, 0, Math.PI * 2); ctx.stroke()
    }
    ctx.restore()

    // edges: core → system, system → agent
    const edge = (from, to, key, bend) => {
      const a = vis[key] * ease
      if (a < 0.02) return
      const [x1, y1] = to
      let x0, y0
      if (from) [x0, y0] = from
      else {
        const d = Math.hypot(x1 - cx, y1 - cy) || 1
        x0 = cx + ((x1 - cx) / d) * R * 1.2; y0 = cy + ((y1 - cy) / d) * R * 1.2
      }
      const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy) || 1
      const p0 = [x0 + (dx / len) * (from ? nr + 3 : 0), y0 + (dy / len) * (from ? nr + 3 : 0)]
      const p1 = [x1 - (dx / len) * (nr + 3), y1 - (dy / len) * (nr + 3)]
      const c = [(p0[0] + p1[0]) / 2 - (dy / len) * len * bend, (p0[1] + p1[1]) / 2 + (dx / len) * len * bend]
      const active = states[key] === 'active'
      ctx.strokeStyle = rgba(FLOW, a * (active ? 0.75 : 0.35))
      ctx.lineWidth = active ? 1.4 : 1
      ctx.beginPath(); ctx.moveTo(p0[0], p0[1]); ctx.quadraticCurveTo(c[0], c[1], p1[0], p1[1]); ctx.stroke()
      if (active && !reduced) {
        ctx.shadowColor = rgba(FLOW, 0.9)
        ctx.shadowBlur = 8
        for (let j = 0; j < 2; j++) {
          const u = (t * 0.85 + j * 0.5 + (key.length % 3) * 0.17) % 1
          const [px, py] = qp(p0, c, p1, u)
          ctx.fillStyle = rgba(FLOW, a * Math.sin(u * Math.PI))
          ctx.beginPath(); ctx.arc(px, py, 2.2, 0, Math.PI * 2); ctx.fill()
        }
        ctx.shadowBlur = 0
      }
    }
    for (const key of keys) edge(meta[key].parent ? pos[meta[key].parent] : null, pos[key], key, meta[key].parent ? 0.18 : 0.12)

    // nodes: a small ring with the icon; segmented rotating ring and a halo while active; agents get a label
    for (const key of keys) {
      const a = vis[key] * ease
      if (a < 0.02) continue
      const [x, y] = pos[key]
      const active = states[key] === 'active'
      const pulse = active && !reduced ? 0.5 + 0.5 * Math.sin(t * 4 + key.length) : 0.5
      if (active) {
        const g = ctx.createRadialGradient(x, y, nr * 0.4, x, y, nr * 2.6)
        g.addColorStop(0, rgba(FLOW, (0.22 + pulse * 0.12) * a))
        g.addColorStop(1, rgba(FLOW, 0))
        ctx.fillStyle = g
        ctx.beginPath(); ctx.arc(x, y, nr * 2.6, 0, Math.PI * 2); ctx.fill()
      }
      ctx.fillStyle = `rgba(6, 12, 18, ${0.75 * a})`
      ctx.beginPath(); ctx.arc(x, y, nr, 0, Math.PI * 2); ctx.fill()
      ctx.strokeStyle = rgba(FLOW, a * (active ? 0.95 : 0.55))
      ctx.lineWidth = active ? 1.5 : 1
      ctx.shadowColor = rgba(FLOW, 0.8)
      ctx.shadowBlur = active ? 10 : 0
      ctx.beginPath(); ctx.arc(x, y, nr, 0, Math.PI * 2); ctx.stroke()
      if (active) {
        const spinA = reduced ? 0 : t * 1.6 * (key.length % 2 ? 1 : -1)
        ctx.lineWidth = 1.2
        ctx.strokeStyle = rgba(FLOW, 0.8 * a)
        for (let s = 0; s < 3; s++) {
          const a0 = spinA + (s * Math.PI * 2) / 3
          ctx.beginPath(); ctx.arc(x, y, nr + 5, a0, a0 + 1.1); ctx.stroke()
        }
      }
      ctx.shadowBlur = 0
      const s = nr * 1.05
      ctx.save()
      ctx.translate(x - s / 2, y - s / 2)
      ctx.scale(s / 24, s / 24)
      ctx.strokeStyle = rgba(active ? [255, 226, 170] : FLOW, a)
      ctx.lineWidth = 1.8
      ctx.lineCap = 'round'; ctx.lineJoin = 'round'
      ctx.stroke(icon(meta[key].icon))
      ctx.restore()
      if (meta[key].parent) {
        ctx.font = "600 10px 'Inter Variable', system-ui, sans-serif"
        ctx.textAlign = 'center'; ctx.textBaseline = 'top'
        ctx.fillStyle = rgba(active ? [255, 226, 170] : FLOW, a * 0.85)
        ctx.fillText(meta[key].label.toUpperCase(), x, y + nr + (active ? 10 : 6))
      }
      drawn.push({ key, label: meta[key].label, x, y, r: nr, a })
    }
  }
  let raf = requestAnimationFrame(frame)

  return {
    set(s) { if (PALETTE[s]) state = s },
    level(x) { levelTarget = Math.max(levelTarget, Math.min(1, x)) },
    flow(f) { flowData = f },
    pointer(x, y) { ptr = x == null ? null : [x, y] },
    hit(x, y) {
      let best = null, bd = Infinity
      for (const n of drawn) {
        const d = Math.hypot(n.x - x, n.y - y)
        if (n.a > 0.15 && d < n.r + 8 && d < bd) { best = n; bd = d }
      }
      if (!best || !flowData) return null
      return { key: best.key, label: best.label, detail: flowData.nodes[best.key]?.detail ?? '', x: best.x, y: best.y }
    },
    stop() { cancelAnimationFrame(raf); ro.disconnect() },
  }
}
