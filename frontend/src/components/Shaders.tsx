import React, { Component, memo, useEffect, useRef, useState, type ReactNode } from 'react'

import { LiquidMetal } from '@paper-design/shaders-react'
import { ShaderGradient, ShaderGradientCanvas } from '@shadergradient/react'

import { AmbientDepthDust } from '@/components/Scene3D'
import type { CoreState } from '@/lib/core'

class WebGLBoundary extends Component<{ fallback?: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (this.props.fallback ?? null) : this.props.children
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

const BG_PALETTE: Record<CoreState, { c1: string; c2: string; c3: string; speed: number; brightness: number }> = {
  idle: { c1: '#030811', c2: '#0b3545', c3: '#186a73', speed: 0.16, brightness: 0.62 },
  listening: { c1: '#030e0c', c2: '#0c4438', c3: '#1d7d66', speed: 0.28, brightness: 0.72 },
  thinking: { c1: '#050810', c2: '#132b3d', c3: '#5a3f1a', speed: 0.34, brightness: 0.7 },
  speaking: { c1: '#030b14', c2: '#0e4257', c3: '#258894', speed: 0.26, brightness: 0.76 },
}

/**
 * Full-screen WebGL ShaderGradient backdrop tuned to the Abyssal Glass palette.
 * Sits behind the translucent liquid-glass panels and smoothly shifts with TARS's state.
 */
export const AbyssalShaderBackdrop = memo(function AbyssalShaderBackdrop({ state }: { state: CoreState }) {
  const reduced = useReducedMotion()
  const p = BG_PALETTE[state]
  return (
    <WebGLBoundary>
      <div className="pointer-events-none fixed inset-0 -z-20 opacity-85" aria-hidden>
        <ShaderGradientCanvas
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
          pixelDensity={1}
          fov={45}
          pointerEvents="none"
        >
          <ShaderGradient
            control="props"
            type="waterPlane"
            animate={reduced ? 'off' : 'on'}
            color1={p.c1}
            color2={p.c2}
            color3={p.c3}
            uSpeed={p.speed}
            uStrength={2.2}
            uDensity={1.35}
            uFrequency={3.2}
            uAmplitude={1.2}
            lightType="3d"
            brightness={p.brightness}
            grain="on"
            grainBlending={0.08}
            cDistance={3.2}
            cPolarAngle={115}
            cAzimuthAngle={180}
            cameraZoom={1}
            reflection={0.22}
          />
          <AmbientDepthDust state={state} />
        </ShaderGradientCanvas>
      </div>
    </WebGLBoundary>
  )
})

const CHROME_PALETTE: Record<CoreState, { tint: string; speed: number; distortion: number; shiftRed: number; shiftBlue: number }> = {
  idle: { tint: '#48e5d4', speed: 0.36, distortion: 0.14, shiftRed: 0.22, shiftBlue: 0.34 },
  listening: { tint: '#5ee3a1', speed: 0.72, distortion: 0.22, shiftRed: 0.18, shiftBlue: 0.28 },
  thinking: { tint: '#f5b14c', speed: 1.15, distortion: 0.28, shiftRed: 0.36, shiftBlue: 0.16 },
  speaking: { tint: '#a8f7ff', speed: 0.92, distortion: 0.24, shiftRed: 0.26, shiftBlue: 0.38 },
}

/**
 * Liquid-chrome metallic heart (paper-design/liquid-logo shader) centered inside the 3D Fibonacci core.
 * Matches lib/core.ts's exact center (cy = h/2 - 8) and radius formula so it never overlaps the orbits.
 */
export const ChromeCoreOverlay = memo(function ChromeCoreOverlay({
  state,
  compact,
}: {
  state: CoreState
  compact: boolean
}) {
  const reduced = useReducedMotion()
  const boxRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 480, h: 480 })

  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const update = () => {
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.height > 0) setSize({ w: r.width, h: r.height })
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Exact match to lib/core.ts R0 / fit calculation
  const R0 = Math.min(size.w, size.h) * 0.26
  const ax = Math.max(60, Math.min(size.w / 2 - 54, R0 * 3.3))
  const ay = Math.max(50, Math.min(size.h / 2 - 8 - 44, R0 * 2.2))
  const fit = Math.max(0.4, Math.min(0.72, (0.58 * ax - 20) / (1.8 * R0), (0.9 * ay - 20) / (1.8 * R0)))
  const R = R0 * (compact ? fit : 1)
  const diameter = Math.max(44, Math.round(R * 1.46))

  const c = CHROME_PALETTE[state]
  return (
    <WebGLBoundary>
      <div
        ref={boxRef}
        aria-hidden
        className="pointer-events-none absolute inset-0 flex items-center justify-center"
      >
        <div
          className="relative overflow-hidden rounded-full transition-[width,height] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{
            width: diameter,
            height: diameter,
            transform: 'translateY(-8px)',
            maskImage: 'radial-gradient(circle, #000 44%, rgba(0,0,0,0.65) 56%, transparent 72%)',
            WebkitMaskImage: 'radial-gradient(circle, #000 44%, rgba(0,0,0,0.65) 56%, transparent 72%)',
            filter: 'contrast(1.08) saturate(1.12)',
          }}
        >
          <LiquidMetal
            style={{ width: '100%', height: '100%' }}
            colorBack="#00000000"
            colorTint={c.tint}
            shape="circle"
            repetition={2.6}
            softness={0.18}
            distortion={c.distortion}
            contour={0.44}
            angle={32}
            shiftRed={c.shiftRed}
            shiftBlue={c.shiftBlue}
            scale={0.86}
            speed={reduced ? 0 : c.speed}
          />
        </div>
      </div>
    </WebGLBoundary>
  )
})
