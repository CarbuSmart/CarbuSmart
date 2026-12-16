import { useEffect, useRef } from 'react'
import { couleur } from './format'

export type Point = { id: string; lat: number; lon: number; p: number | null; ecartee?: boolean; rupture?: boolean }
type Props = {
  points: Point[]
  bornes: number[]
  centre?: { lat: number; lon: number; rayonKm: number }
  selection?: string | null
  onSelect: (id: string) => void
  onVue?: (visibles: Point[]) => void
  libelle: string
}

let departements: Promise<any> | null = null
const chargerDepartements = () => (departements ??= fetch('/dep.json').then(r => r.json()))
const K = Math.cos((46.5 * Math.PI) / 180)
const prj = (lon: number, lat: number) => [lon * K, -lat] as const

function couleurCss(nom: string) {
  const s = document.createElement('span')
  s.style.color = `var(${nom})`
  s.hidden = true
  document.body.append(s)
  const c = getComputedStyle(s).color
  s.remove()
  return c
}

/**
 * Carte en canvas (sans tuiles externes : aucune requête vers un service tiers).
 * Accessible au clavier (flèches, + et −) ; la liste des stations à côté donne la même information (RGAA 4.1, critère 1.3).
 */
export function Carte({ points, bornes, centre, selection, onSelect, onVue, libelle }: Props) {
  const ref = useRef<HTMLCanvasElement>(null)
  const etat = useRef({ k: 1, x: 0, y: 0, w: 0, h: 0, dep: null as any, init: false })
  const props = useRef({ points, bornes, centre, selection, onSelect, onVue })
  props.current = { points, bornes, centre, selection, onSelect, onVue }

  const versEcran = (lon: number, lat: number) => {
    const [a, b] = prj(lon, lat)
    const e = etat.current
    return [a * e.k + e.x, b * e.k + e.y] as const
  }

  const cadrer = () => {
    const e = etat.current
    const c = props.current.centre
    const [lon0, lat0, lon1, lat1] = c
      ? [c.lon - c.rayonKm / (111 * K), c.lat + c.rayonKm / 111, c.lon + c.rayonKm / (111 * K), c.lat - c.rayonKm / 111]
      : [-5.2, 51.2, 9.6, 41.3]
    const [x0, y0] = prj(lon0, lat0), [x1, y1] = prj(lon1, lat1)
    e.k = Math.min(e.w / (x1 - x0), e.h / (y1 - y0)) * 0.94
    e.x = e.w / 2 - ((x0 + x1) / 2) * e.k
    e.y = e.h / 2 - ((y0 + y1) / 2) * e.k
  }

  const dessiner = () => {
    const cv = ref.current
    const e = etat.current
    if (!cv || !e.w) return
    const cx = cv.getContext('2d')!
    const { points, bornes, centre, selection, onVue } = props.current
    cx.clearRect(0, 0, e.w, e.h)
    if (e.dep) {
      cx.fillStyle = couleurCss('--soft'); cx.strokeStyle = couleurCss('--line'); cx.lineWidth = 1
      for (const f of e.dep.features) {
        const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates
        cx.beginPath()
        for (const poly of polys) for (const ring of poly) {
          ring.forEach((c: number[], i: number) => { const [x, y] = versEcran(c[0], c[1]); i ? cx.lineTo(x, y) : cx.moveTo(x, y) })
          cx.closePath()
        }
        cx.fill(); cx.stroke()
      }
    }
    if (centre) {
      const [x, y] = versEcran(centre.lon, centre.lat)
      const [, y2] = versEcran(centre.lon, centre.lat + centre.rayonKm / 111)
      cx.beginPath(); cx.arc(x, y, Math.abs(y - y2), 0, 7); cx.strokeStyle = couleurCss('--ink2'); cx.setLineDash([6, 6]); cx.lineWidth = 1.5; cx.stroke(); cx.setLineDash([])
      cx.beginPath(); cx.arc(x, y, 6, 0, 7); cx.fillStyle = couleurCss('--ink'); cx.fill()
    }
    const r = Math.max(1.6, Math.min(8, e.k / 45))
    const visibles: Point[] = []
    const tries = [...points].sort((a, b) => (b.p ?? 9) - (a.p ?? 9))
    for (const s of tries) {
      const [x, y] = versEcran(s.lon, s.lat)
      if (x < -10 || y < -10 || x > e.w + 10 || y > e.h + 10) continue
      visibles.push(s)
      cx.beginPath(); cx.arc(x, y, r, 0, 7)
      if (s.rupture || s.p == null) { cx.strokeStyle = couleurCss('--rupt'); cx.lineWidth = 1.5; cx.stroke() }
      else if (s.ecartee) { cx.strokeStyle = couleurCss('--ink2'); cx.lineWidth = 1.5; cx.stroke() }
      else { cx.fillStyle = couleur(s.p, bornes); cx.fill() }
    }
    const sel = points.find(p => p.id === selection)
    if (sel) {
      const [x, y] = versEcran(sel.lon, sel.lat)
      cx.beginPath(); cx.arc(x, y, r + 6, 0, 7); cx.strokeStyle = couleurCss('--ink'); cx.lineWidth = 3; cx.stroke()
    }
    onVue?.(visibles)
  }

  const zoom = (f: number, px = etat.current.w / 2, py = etat.current.h / 2) => {
    const e = etat.current
    e.x = px - (px - e.x) * f; e.y = py - (py - e.y) * f; e.k *= f
    dessiner()
  }

  useEffect(() => {
    const cv = ref.current!
    const ajuster = () => {
      const b = cv.getBoundingClientRect(), d = devicePixelRatio || 1
      const e = etat.current
      e.w = b.width; e.h = b.height; cv.width = b.width * d; cv.height = b.height * d
      cv.getContext('2d')!.setTransform(d, 0, 0, d, 0, 0)
      if (!e.init && e.w) { cadrer(); e.init = true }
      dessiner()
    }
    const ro = new ResizeObserver(ajuster)
    ro.observe(cv)
    chargerDepartements().then((d: any) => { etat.current.dep = d; dessiner() }).catch(() => {})
    const pts = new Map<number, [number, number]>()
    let bouge = false
    const molette = (ev: WheelEvent) => { ev.preventDefault(); const b = cv.getBoundingClientRect(); zoom(ev.deltaY < 0 ? 1.25 : 0.8, ev.clientX - b.left, ev.clientY - b.top) }
    const bas = (ev: PointerEvent) => { cv.setPointerCapture(ev.pointerId); pts.set(ev.pointerId, [ev.clientX, ev.clientY]); bouge = false }
    const deplace = (ev: PointerEvent) => {
      const p = pts.get(ev.pointerId); if (!p) return
      const dx = ev.clientX - p[0], dy = ev.clientY - p[1]
      if (Math.abs(dx) + Math.abs(dy) > 3) bouge = true
      etat.current.x += dx; etat.current.y += dy; pts.set(ev.pointerId, [ev.clientX, ev.clientY]); dessiner()
    }
    const haut = (ev: PointerEvent) => {
      pts.delete(ev.pointerId)
      if (bouge) return
      const b = cv.getBoundingClientRect(), px = ev.clientX - b.left, py = ev.clientY - b.top
      let best: Point | null = null, bd = 14
      for (const s of props.current.points) { const [x, y] = versEcran(s.lon, s.lat); const d = Math.hypot(x - px, y - py); if (d < bd) { bd = d; best = s } }
      if (best) props.current.onSelect(best.id)
    }
    const clavier = (ev: KeyboardEvent) => {
      const m: Record<string, [number, number]> = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }
      if (m[ev.key]) { ev.preventDefault(); etat.current.x += m[ev.key][0]; etat.current.y += m[ev.key][1]; dessiner() }
      else if (ev.key === '+' || ev.key === '=') zoom(1.4)
      else if (ev.key === '-') zoom(1 / 1.4)
    }
    cv.addEventListener('wheel', molette, { passive: false })
    cv.addEventListener('pointerdown', bas); cv.addEventListener('pointermove', deplace); cv.addEventListener('pointerup', haut)
    cv.addEventListener('keydown', clavier)
    return () => { ro.disconnect(); cv.removeEventListener('wheel', molette); cv.removeEventListener('pointerdown', bas); cv.removeEventListener('pointermove', deplace); cv.removeEventListener('pointerup', haut); cv.removeEventListener('keydown', clavier) }
  }, [])

  useEffect(() => { if (etat.current.w) cadrer(); dessiner() }, [centre?.lat, centre?.lon, centre?.rayonKm])
  useEffect(() => { dessiner() }, [points, bornes, selection])

  return (
    <>
      <canvas ref={ref} tabIndex={0} role="img" aria-label={libelle} style={{ width: '100%', height: '100%', display: 'block', touchAction: 'none' }} />
      <div className="mtools">
        <button type="button" aria-label="Zoomer" onClick={() => zoom(1.5)}>+</button>
        <button type="button" aria-label="Dézoomer" onClick={() => zoom(1 / 1.5)}>−</button>
        <button type="button" aria-label="Recentrer la carte" style={{ fontSize: 15 }} onClick={() => { cadrer(); dessiner() }}>⌖</button>
      </div>
    </>
  )
}
