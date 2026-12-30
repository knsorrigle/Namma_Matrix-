import { useEffect, useRef } from 'react'
import { citizenSheet, SH, SW } from '../city/sprites.js'

// The same little person as on the map, enlarged.
export default function Sprite({ citizen, scale = 3 }) {
  const ref = useRef(null)
  const { id, gender, sector, age } = citizen
  useEffect(() => {
    const g = ref.current.getContext('2d')
    g.clearRect(0, 0, SW, SH)
    g.drawImage(citizenSheet(citizen), 0, 0, SW, SH, 0, 0, SW, SH)
  }, [id, gender, sector, age]) // eslint-disable-line
  return <canvas ref={ref} className="sprite" width={SW} height={SH} style={{ width: SW * scale, height: SH * scale }} aria-hidden="true" />
}
