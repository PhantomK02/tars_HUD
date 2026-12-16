import React, { Component, memo, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react'

import { Canvas, useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'

import type { CoreState } from '@/lib/core'
import { agentKey, nodeState, sysKey, type FlowData, type System } from '@/lib/useFlow'
import type { ProjectTask } from '@/lib/useProjects'

class SceneBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? null : this.props.children
  }
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)').matches : false,
  )
  useEffect(() => {
    const m = window.matchMedia('(prefers-reduced-motion: reduce)')
    const on = () => setReduced(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return reduced
}

// ============================================================================
// #4 Ambient 3D Depth Particles (mounted directly inside ShaderGradientCanvas)
// ============================================================================

const DUST_COLOR: Record<CoreState, string> = {
  idle: '#7ceee2',
  listening: '#6ee7b7',
  thinking: '#f7c16c',
  speaking: '#b4f5ff',
}

export const AmbientDepthDust = memo(function AmbientDepthDust({ state }: { state: CoreState }) {
  const reduced = useReducedMotion()
  const ref = useRef<THREE.Points>(null)
  const ptr = useRef({ x: 0, y: 0 })

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      ptr.current.x = (e.clientX / window.innerWidth - 0.5) * 2
      ptr.current.y = -(e.clientY / window.innerHeight - 0.5) * 2
    }
    window.addEventListener('pointermove', onMove, { passive: true })
    return () => window.removeEventListener('pointermove', onMove)
  }, [])

  const geometry = useMemo(() => {
    const count = 140
    const pos = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      // Deterministic pseudo-random distribution so React StrictMode stays pure
      const s1 = Math.sin(i * 12.9898 + 1.2) * 43758.5453
      const s2 = Math.sin(i * 78.233 + 3.4) * 19341.123
      const s3 = Math.sin(i * 39.425 + 7.1) * 28411.771
      pos[i * 3] = ((s1 - Math.floor(s1)) - 0.5) * 11
      pos[i * 3 + 1] = ((s2 - Math.floor(s2)) - 0.5) * 7
      pos[i * 3 + 2] = ((s3 - Math.floor(s3)) - 0.5) * 5 - 1.5
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    return g
  }, [])

  useEffect(() => () => geometry.dispose(), [geometry])

  const colTarget = useMemo(() => new THREE.Color(), [])

  useFrame(({ clock }, dt) => {
    const p = ref.current
    if (!p) return
    const mat = p.material as THREE.PointsMaterial
    colTarget.set(DUST_COLOR[state])
    mat.color.lerp(colTarget, Math.min(1, dt * 3))
    if (reduced) return
    const t = clock.getElapsedTime()
    const spd = state === 'thinking' ? 0.12 : 0.04
    p.rotation.y = t * spd + ptr.current.x * 0.14
    p.rotation.x = Math.sin(t * 0.15) * 0.06 + ptr.current.y * 0.08
  })

  return (
    <points ref={ref} geometry={geometry}>
      <pointsMaterial
        size={0.032}
        color={DUST_COLOR[state]}
        transparent
        opacity={0.42}
        sizeAttenuation
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </points>
  )
})

// ============================================================================
// #2 Voice-Reactive 3D Harmonic Wave Ring + #1 3D Orbital Agent Graph
// ============================================================================

const WAVE_COLOR: Record<CoreState, string> = {
  idle: '#48e5d4',
  listening: '#5ee3a1',
  thinking: '#f5b14c',
  speaking: '#a8f7ff',
}

function coreMetrics(w: number, h: number, compact: boolean) {
  const R0 = Math.min(w, h) * 0.26
  const ax = Math.max(60, Math.min(w / 2 - 54, R0 * 3.3))
  const ay = Math.max(50, Math.min(h / 2 - 8 - 44, R0 * 2.2))
  const fit = Math.max(0.4, Math.min(0.72, (0.58 * ax - 20) / (1.8 * R0), (0.9 * ay - 20) / (1.8 * R0)))
  return { R0, R: R0 * (compact ? fit : 1), ax, ay }
}

function VoiceWaveRing({
  state,
  levelRef,
  compact,
  reduced,
}: {
  state: CoreState
  levelRef: MutableRefObject<number>
  compact: boolean
  reduced: boolean
}) {
  const { viewport, size } = useThree()
  const lineRef = useRef<THREE.LineLoop>(null)
  const line2Ref = useRef<THREE.LineLoop>(null)
  const segments = 128

  const [geo1, geo2] = useMemo(() => {
    const make = () => {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(segments * 3), 3))
      return g
    }
    return [make(), make()]
  }, [])

  useEffect(
    () => () => {
      geo1.dispose()
      geo2.dispose()
    },
    [geo1, geo2],
  )

  const smoothLevel = useRef(0)
  const smoothR = useRef(0)
  const targetColor = useMemo(() => new THREE.Color(), [])

  const pxToWorld = size.height > 0 ? viewport.height / size.height : 0.01
  const yOffset = 8 * pxToWorld // matches core.ts cy = h/2 - 8

  useFrame(({ clock }, dt) => {
    const t = clock.getElapsedTime()
    const { R } = coreMetrics(size.width, size.height, compact)
    const targetRw = R * pxToWorld * 1.44
    smoothR.current = smoothR.current === 0 ? targetRw : THREE.MathUtils.lerp(smoothR.current, targetRw, Math.min(1, dt * 5))

    const raw = state === 'speaking' ? Math.max(levelRef.current, 0.35 + Math.sin(t * 8.5) * 0.25) : levelRef.current
    smoothLevel.current = THREE.MathUtils.lerp(smoothLevel.current, raw, Math.min(1, dt * 12))

    const activeVoice = state === 'listening' || state === 'speaking'
    const amp = reduced ? 0 : smoothR.current * (activeVoice ? 0.06 + smoothLevel.current * 0.16 : state === 'thinking' ? 0.032 : 0.012)
    const baseR = smoothR.current
    const freq = state === 'listening' ? 6 : state === 'speaking' ? 8 : 4

    const updateGeo = (geo: THREE.BufferGeometry, phase: number, rMul: number, zTilt: number) => {
      const attr = geo.getAttribute('position') as THREE.BufferAttribute
      for (let i = 0; i < segments; i++) {
        const a = (i / segments) * Math.PI * 2
        const wave = Math.sin(a * freq + t * (activeVoice ? 6.5 : 2.2) + phase) * amp
        const wave2 = Math.cos(a * (freq * 0.5) - t * 3.1 + phase) * amp * 0.45
        const r = baseR * rMul + wave + wave2
        attr.setXYZ(i, Math.cos(a) * r, Math.sin(a) * r, Math.sin(a * 2 + t + phase) * zTilt * smoothR.current * (0.3 + smoothLevel.current))
      }
      attr.needsUpdate = true
    }

    updateGeo(geo1, 0, 1.0, 0.14)
    updateGeo(geo2, Math.PI * 0.65, 1.07, -0.16)

    targetColor.set(WAVE_COLOR[state])
    if (lineRef.current) {
      const m = lineRef.current.material as THREE.LineBasicMaterial
      m.color.lerp(targetColor, Math.min(1, dt * 5))
      m.opacity = activeVoice ? 0.8 : state === 'thinking' ? 0.45 : 0.2
      lineRef.current.rotation.z = reduced ? 0 : t * 0.14
      lineRef.current.rotation.x = 0.26
    }
    if (line2Ref.current) {
      const m = line2Ref.current.material as THREE.LineBasicMaterial
      m.color.lerp(targetColor, Math.min(1, dt * 5))
      m.opacity = activeVoice ? 0.45 : state === 'thinking' ? 0.24 : 0.09
      line2Ref.current.rotation.z = reduced ? 0 : -t * 0.11
      line2Ref.current.rotation.y = 0.3
    }
  })

  return (
    <group position={[0, yOffset, 0]}>
      <lineLoop ref={lineRef} geometry={geo1}>
        <lineBasicMaterial color={WAVE_COLOR[state]} transparent opacity={0.28} blending={THREE.AdditiveBlending} />
      </lineLoop>
      <lineLoop ref={line2Ref} geometry={geo2}>
        <lineBasicMaterial color={WAVE_COLOR[state]} transparent opacity={0.14} blending={THREE.AdditiveBlending} />
      </lineLoop>
    </group>
  )
}

type OrbitNode = { key: string; radius: number; angle: number; active: boolean; isSystem: boolean }

function AgentOrbitGraph({
  systems,
  flow,
  reduced,
}: {
  systems: System[]
  flow: FlowData
  reduced: boolean
}) {
  const { viewport, size } = useThree()
  const groupRef = useRef<THREE.Group>(null)

  const pxToWorld = size.height > 0 ? viewport.height / size.height : 0.01
  const yOffset = 8 * pxToWorld
  const maxR = Math.min(viewport.width, viewport.height) * 0.43
  const { R } = coreMetrics(size.width, size.height, true)
  const Rw = R * pxToWorld
  // Keep 3D orbit tracks strictly inside the column width and clear of the core + 2D nodes
  const innerR = Math.min(maxR * 0.78, Math.max(Rw * 2.05, maxR * 0.62))
  const outerR = Math.min(maxR * 0.96, Math.max(Rw * 2.55, maxR * 0.84))
  const sysOrbR = Math.min(0.068, Math.max(0.04, Rw * 0.15))
  const agOrbR = Math.min(0.048, Math.max(0.028, Rw * 0.1))

  const nodes = useMemo<OrbitNode[]>(() => {
    const now = Date.now()
    const activeSys = systems.filter((s) => flow.running[s.id] || nodeState(sysKey(s.id), flow, now) === 'active')
    if (!activeSys.length) return []
    const out: OrbitNode[] = []
    activeSys.forEach((s, si) => {
      const baseAngle = (si / activeSys.length) * Math.PI * 2 + 0.55
      out.push({ key: sysKey(s.id), radius: innerR, angle: baseAngle, active: !!flow.running[s.id], isSystem: true })
      const ags = s.agents.filter((a) => nodeState(agentKey(s.id, a.id), flow, now) === 'active')
      ags.forEach((a, ai) => {
        const spread = ags.length > 1 ? ((ai / (ags.length - 1)) - 0.5) * 0.85 : 0.35
        out.push({ key: agentKey(s.id, a.id), radius: outerR, angle: baseAngle + spread, active: true, isSystem: false })
      })
    })
    return out
  }, [systems, flow, innerR, outerR])

  useFrame(({ clock }) => {
    if (!groupRef.current || reduced) return
    const t = clock.getElapsedTime()
    groupRef.current.rotation.z = t * 0.1
    groupRef.current.rotation.x = 0.36 + Math.sin(t * 0.4) * 0.06
  })

  if (!nodes.length) return null

  return (
    <group ref={groupRef} position={[0, yOffset, 0]}>
      <mesh>
        <torusGeometry args={[innerR, 0.004, 8, 96]} />
        <meshBasicMaterial color="#48e5d4" transparent opacity={0.18} />
      </mesh>
      <mesh>
        <torusGeometry args={[outerR, 0.0035, 8, 96]} />
        <meshBasicMaterial color="#f5b14c" transparent opacity={0.14} />
      </mesh>

      {nodes.map((n) => {
        const x = Math.cos(n.angle) * n.radius
        const y = Math.sin(n.angle) * n.radius
        const z = n.isSystem ? 0.08 : -0.08
        const orbR = n.isSystem ? sysOrbR : agOrbR
        const color = n.active ? '#f5b14c' : '#48e5d4'
        return (
          <group key={n.key} position={[x, y, z]}>
            <mesh>
              <sphereGeometry args={[orbR, 20, 20]} />
              <meshPhysicalMaterial
                color={color}
                emissive={color}
                emissiveIntensity={n.active ? 0.9 : 0.4}
                roughness={0.14}
                metalness={0.35}
                clearcoat={1}
                clearcoatRoughness={0.1}
                transparent
                opacity={0.92}
              />
            </mesh>
            <mesh>
              <sphereGeometry args={[orbR * 1.65, 16, 16]} />
              <meshBasicMaterial color={color} transparent opacity={0.18} blending={THREE.AdditiveBlending} depthWrite={false} />
            </mesh>
          </group>
        )
      })}
    </group>
  )
}

/**
 * Combined R3F scene overlaid on the core area:
 * - #2 Voice-reactive 3D harmonic ring (responds to live microphone / speech level)
 * - #1 3D orbital glass/metal nodes when agent systems are running
 */
export const CoreScene3D = memo(function CoreScene3D({
  state,
  levelRef,
  systems,
  flow,
}: {
  state: CoreState
  levelRef: MutableRefObject<number>
  systems: System[]
  flow: FlowData
}) {
  const reduced = useReducedMotion()
  const compact = Object.values(flow.running).some(Boolean)
  return (
    <SceneBoundary>
      <div className="pointer-events-none absolute inset-0 z-[2]" aria-hidden>
        <Canvas
          camera={{ position: [0, 0, 5.4], fov: 42 }}
          dpr={[1, 1.5]}
          gl={{ alpha: true, antialias: true, powerPreference: 'high-performance' }}
          style={{ width: '100%', height: '100%', background: 'transparent' }}
        >
          <ambientLight intensity={0.6} />
          <pointLight position={[4, 4, 5]} intensity={1.8} color="#b4f5ee" />
          <pointLight position={[-4, -3, 3]} intensity={1.2} color="#f5b14c" />
          <VoiceWaveRing state={state} levelRef={levelRef} compact={compact} reduced={reduced} />
          <AgentOrbitGraph systems={systems} flow={flow} reduced={reduced} />
        </Canvas>
      </div>
    </SceneBoundary>
  )
})

// ============================================================================
// #3 3D Project Health & Judge Ring for CASE Header
// ============================================================================

const SEG_COLORS = {
  in_progress: '#48e5d4',
  review: '#7dd3fc',
  blocked: '#f5b14c',
  done: '#5ee3a1',
  backlog: '#475569',
} as const

const JUDGE_GLOW: Record<'ok' | 'red' | 'amber' | 'teal' | 'dim', string> = {
  ok: '#5ee3a1',
  red: '#ff6470',
  amber: '#f5b14c',
  teal: '#48e5d4',
  dim: '#48e5d4',
}

export const ProjectHealthRing3D = memo(function ProjectHealthRing3D({
  tasks,
  judgeTone = 'teal',
  title,
}: {
  tasks: ProjectTask[]
  judgeTone?: 'ok' | 'red' | 'amber' | 'teal' | 'dim'
  title?: string
}) {
  const reduced = useReducedMotion()
  const ref = useRef<HTMLCanvasElement>(null)

  const segments = useMemo(() => {
    const counts = {
      in_progress: tasks.filter((t) => t.status === 'in_progress').length,
      review: tasks.filter((t) => t.status === 'review').length,
      blocked: tasks.filter((t) => t.status === 'blocked').length,
      done: tasks.filter((t) => t.status === 'done').length,
      backlog: tasks.filter((t) => t.status === 'backlog').length,
    }
    const total = Object.values(counts).reduce((a, b) => a + b, 0)
    if (total === 0) return [{ color: '#48e5d4', start: 0, end: Math.PI * 2 }]
    const gap = 0.14
    let cursor = -Math.PI / 2
    const out: { color: string; start: number; end: number }[] = []
    for (const [k, n] of Object.entries(counts) as [keyof typeof counts, number][]) {
      if (!n) continue
      const slice = (n / total) * Math.PI * 2
      out.push({ color: SEG_COLORS[k], start: cursor, end: cursor + Math.max(0.16, slice - gap) })
      cursor += slice
    }
    return out
  }, [tasks])

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const S = 38
    canvas.width = S * dpr
    canvas.height = S * dpr
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    let raf = 0
    const t0 = performance.now()
    const pulseCol = JUDGE_GLOW[judgeTone]

    const draw = (now: number) => {
      const t = reduced ? 0 : (now - t0) / 1000
      ctx.clearRect(0, 0, S, S)
      const cx = S / 2
      const cy = S / 2
      const r = 13.5
      const tilt = 0.72 + Math.sin(t * 1.1) * 0.14

      // Outer 3D tilted segmented ring
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(t * 0.35)
      ctx.scale(1, tilt)
      ctx.lineWidth = 3.2
      ctx.lineCap = 'round'
      for (const s of segments) {
        ctx.strokeStyle = s.color
        ctx.shadowColor = s.color
        ctx.shadowBlur = 7
        ctx.beginPath()
        ctx.arc(0, 0, r, s.start, s.end)
        ctx.stroke()
      }
      ctx.restore()

      // Inner luminous judge orb
      const pulse = 1 + Math.sin(t * 3.2) * 0.14
      const g = ctx.createRadialGradient(cx - 1.5, cy - 1.5, 0.5, cx, cy, 6.2 * pulse)
      g.addColorStop(0, '#ffffff')
      g.addColorStop(0.45, pulseCol)
      g.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.arc(cx, cy, 6.2 * pulse, 0, Math.PI * 2)
      ctx.fill()

      if (!reduced) raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [segments, judgeTone, reduced])

  return <canvas ref={ref} style={{ width: 38, height: 38 }} className="shrink-0" title={title} aria-label={title} />
})
