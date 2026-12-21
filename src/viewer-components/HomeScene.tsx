import { useEffect, useRef } from 'react'
import * as THREE from 'three'

const V = THREE.Vector3
const floorHeight = 0.53
// Center X/Z, footprint, floor count. Leave a pedestrian court between the four wings.
const blocks = [
    [-3.35, 1.05, 2.85, 2.55, 7],
    [-1.15, -2.15, 3.05, 2.6, 14],
    [3.05, -0.75, 2.65, 2.95, 10],
    [0.8, 2.45, 3.45, 1.8, 4],
]

function buildCampus(scene: THREE.Scene) {
    const shape = new THREE.BoxGeometry()
    const solid = new THREE.MeshLambertMaterial()
    const glass = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.77, depthWrite: false })
    const structure: { transform: THREE.Matrix4, color: THREE.Color }[] = []
    const panels: { transform: THREE.Matrix4, phase: number }[] = []
    function box(x: number, y: number, z: number, w: number, h: number, d: number, color: string) {
        const transform = new THREE.Matrix4().makeScale(w, h, d).setPosition(x, y, z)
        structure.push({ transform, color: new THREE.Color(color) })
    }

    const outlines: number[] = []
    function outline(x: number, y: number, z: number, w: number, d: number) {
        const l = x - w / 2, r = x + w / 2, t = z - d / 2, b = z + d / 2
        outlines.push(l,y,t, r,y,t, r,y,t, r,y,b, r,y,b, l,y,b, l,y,b, l,y,t)
    }
    box(0, -0.14, 0, 10.7, 0.24, 8.1, '#1a3148')
    outline(0, 0, 0, 10.7, 8.1)
    outline(0, -0.24, 0, 10.7, 8.1)
    const roofs: THREE.Vector3[] = []
    blocks.forEach(([x, z, width, depth, floors], index) => {
        const height = floors * floorHeight
        const bays = Math.round(width / 0.38)
        const sides = Math.round(depth / 0.38)
        const left = x - width / 2, back = z - depth / 2
        const front = back + depth, right = left + width
        const frame = '#90b7ca'
        const slab = '#49687e'
        outline(x, 0.005, z, width + 0.48, depth + 0.48)
        box(x, 0.025, z, width + 0.29, 0.09, depth + 0.29, slab)
        box(x, height / 2, z, width * 0.38, height, depth * 0.46, '#20374c')
        // Continuous columns behind the glazing, with a recessed ground floor.
        for (const sign of [-1, 1]) {
            for (let i = 0; i <= bays; i++) {
                box(left + i * width / bays, height / 2, z + sign * depth / 2, 0.035, height, 0.045, frame)
            }
            for (let i = 1; i < sides; i++) {
                box(x + sign * width / 2, height / 2, back + i * depth / sides, 0.045, height, 0.035, frame)
            }
        }
        for (let f = 1; f <= floors; f++) {
            const y = f * floorHeight
            const terrace = f === floors || f % 4 === 0
            const overhang = terrace ? 0.25 : 0.09
            box(x, y, z, width + overhang, 0.058, depth + overhang, terrace ? frame : slab)
            outline(x, y + 0.03, z, width + overhang, depth + overhang)
            if (f === 1) continue
            // The camera stays in the same quadrant. Only the two exposed facades need panes.
            for (let i = 0; i < bays + sides; i++) {
                const facing = i < bays
                const step = facing ? width / bays : depth / sides
                const px = facing ? left + (i + 0.5) * step : right
                const pz = facing ? front : front - (i - bays + 0.5) * step
                const transform = new THREE.Matrix4().makeScale(facing ? step - 0.04 : 0.012, floorHeight - 0.085,
                    facing ? 0.012 : step - 0.04).setPosition(px, y - floorHeight / 2, pz)
                const phase = 0.32 * f + 0.48 * Math.floor(i / 2) + index * 1.9 + 0.16 * Math.sin(i * 83 + f * 47)
                panels.push({ transform, phase })
            }
        }
        // Lift housings, louvres and plant on the roof.
        box(x - 0.24, height + 0.19, z, 0.95, 0.33, 0.7, '#456278')
        outline(x - 0.24, height + 0.36, z, 0.95, 0.7)
        for (let i = 0; i < 6; i++) {
            box(x - 0.62 + i * 0.15, height + 0.37, z, 0.06, 0.02, 0.6, frame)
        }
        for (let i = 0; i < 3; i++) {
            box(x + 0.65, height + 0.1, z - 0.45 + i * 0.45, 0.36, 0.15, 0.32, '#284259')
        }
        roofs.push(new V(x + 0.22, height + 0.48, z))
    })

    const frame = new THREE.InstancedMesh(shape, solid, structure.length)
    structure.forEach(({ transform, color }, i) => {
        frame.setMatrixAt(i, transform)
        frame.setColorAt(i, color)
    })
    const facade = new THREE.InstancedMesh(shape, glass, panels.length)
    panels.forEach(({ transform }, i) => facade.setMatrixAt(i, transform))
    const lines = new THREE.LineSegments(
        new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(outlines, 3)),
        new THREE.LineBasicMaterial({ color: '#b2e5fc', transparent: true, opacity: 0.53 }),
    )
    scene.add(frame, facade, lines)
    const palette = ['#155780', '#00b5c3', '#5be3be', '#ecdf70', '#ff8845', '#f15158'].map(c => new THREE.Color(c))
    const tint = new THREE.Color()
    function update(time: number) {
        panels.forEach(({ phase }, i) => {
            const value = (0.5 + 0.499 * Math.sin(phase + time * 0.28)) * (palette.length - 1)
            const k = Math.floor(value)
            facade.setColorAt(i, tint.lerpColors(palette[k], palette[k + 1], value - k))
        })
        if (facade.instanceColor) facade.instanceColor.needsUpdate = true
    }
    return { roofs, update }
}

function buildConnections(scene: THREE.Scene, roofs: THREE.Vector3[]) {
    const paths = [[0, 1], [1, 2], [2, 3], [3, 0], [1, 3]].map(([a, b]) => {
        const mid = roofs[a].clone().lerp(roofs[b], 0.5)
        mid.y = Math.max(roofs[a].y, roofs[b].y) + 1.7
        return new THREE.QuadraticBezierCurve3(roofs[a], mid, roofs[b])
    })
    const wire = new THREE.LineBasicMaterial({ color: '#71e6ff', transparent: true, opacity: 0.62 })
    const light = new THREE.MeshBasicMaterial({ color: '#dbffff' })
    const orb = new THREE.SphereGeometry(0.055, 12, 8)
    const ring = new THREE.RingGeometry(0.13, 0.15, 40)
    const glow = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: `
            varying vec2 vUv;
            void main() {
                vUv = uv;
                vec4 center = modelViewMatrix * vec4(0., 0., 0., 1.);
                center.xy += position.xy;
                gl_Position = projectionMatrix * center;
            }`,
        fragmentShader: `
            varying vec2 vUv;
            void main() {
                float strength = pow(max(0., 1. - 2. * length(vUv - 0.5)), 3.);
                gl_FragColor = vec4(0.18, 0.85, 1., strength);
            }`,
    })
    const plane = new THREE.PlaneGeometry(0.95, 0.95)
    roofs.forEach(position => {
        const node = new THREE.Mesh(orb, light)
        node.position.copy(position)
        node.scale.setScalar(1.6)
        const halo = new THREE.Mesh(ring, light)
        halo.rotation.x = -Math.PI / 2
        node.add(halo, new THREE.Mesh(plane, glow))
        scene.add(node)
    })
    const pulses = paths.map(path => {
        const pulse = new THREE.Mesh(orb, light)
        pulse.add(new THREE.Mesh(plane, glow))
        scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(path.getPoints(52)), wire), pulse)
        return pulse
    })
    return (time: number) => paths.forEach((path, i) => {
        path.getPointAt((time * 0.18 + i * 0.38) % 1, pulses[i].position)
    })
}

function start(canvas: HTMLCanvasElement, renderer: THREE.WebGLRenderer, onFailure: () => void) {
    const scene = new THREE.Scene()
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 90)
    const sun = new THREE.DirectionalLight('#e4faff', 2.4)
    sun.position.set(-4, 8, 4)
    scene.add(sun, new THREE.HemisphereLight('#e1eeff', '#56729e', 1.45))
    const grid = new THREE.GridHelper(40, 50, '#5098b8', '#376b88')
    grid.position.y = -0.27
    grid.material.transparent = true
    grid.material.opacity = 0.3
    scene.add(grid)
    const campus = buildCampus(scene)
    const animateLinks = buildConnections(scene, campus.roofs)
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    const pointer = new THREE.Vector2()
    const offset = new THREE.Vector2()
    let time = 0, previous = 0, request = 0, remainder = 0

    let ready = false
    function draw() {
        offset.lerp(pointer, 0.08)
        const angle = 0.55 + Math.sin(time * 0.13) * 0.105 + offset.x * 0.065
        camera.position.set(24 * Math.sin(angle), 15 + offset.y * 1.8, 24 * Math.cos(angle))
        camera.lookAt(0, 2.7, 0)
        campus.update(time)
        animateLinks(time)
        try {
            renderer.render(scene, camera)
            if (!ready && !renderer.getContext().isContextLost()) {
                ready = true
                canvas.parentElement?.classList.add('is-ready')
            }
        } catch (error) {
            console.warn('Using the static Home background', error)
            onFailure()
        }
    }
    function resize() {
        const { clientWidth: width, clientHeight: height } = canvas
        if (!width || !height) return
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5))
        renderer.setSize(width, height, false)
        const portrait = width < height
        const scale = Math.min(width * (portrait ? 0.70 : 0.56) / 13.6, height / 15.4)
        const centerX = portrait ? 0.55 : 0.705
        const centerY = portrait ? 0.55 : 0.48
        camera.left = -width * centerX / scale
        camera.right = width * (1 - centerX) / scale
        camera.top = height * centerY / scale
        camera.bottom = -height * (1 - centerY) / scale
        camera.updateProjectionMatrix()
        play()
        draw()
    }
    function tick(now: number) {
        request = requestAnimationFrame(tick)
        const elapsed = Math.min(now - previous, 80)
        previous = now
        time += elapsed / 1000
        remainder += elapsed
        if (remainder < 1000 / 30) return
        remainder %= 1000 / 30
        draw()
    }
    function play() {
        cancelAnimationFrame(request)
        if (document.hidden || reduced.matches) return
        previous = performance.now()
        request = requestAnimationFrame(tick)
    }
    function move(event: PointerEvent) {
        pointer.set(event.clientX / window.innerWidth - 0.5, event.clientY / window.innerHeight - 0.5)
    }
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    document.addEventListener('visibilitychange', play)
    reduced.addEventListener('change', play)
    window.addEventListener('pointermove', move)
    return () => {
        cancelAnimationFrame(request)
        observer.disconnect()
        document.removeEventListener('visibilitychange', play)
        reduced.removeEventListener('change', play)
        window.removeEventListener('pointermove', move)
        const resources = new Set<{ dispose(): void }>()
        scene.traverse(object => {
            if (object instanceof THREE.Mesh || object instanceof THREE.Line) {
                resources.add(object.geometry)
                resources.add(object.material)
            }
            if (object instanceof THREE.InstancedMesh) resources.add(object)
        })
        resources.forEach(resource => resource.dispose())
    }
}

export default function HomeScene() {
    const ref = useRef<HTMLCanvasElement>(null)
    useEffect(() => {
        const canvas = ref.current
        if (!canvas) return
        const layer = canvas.parentElement
        let renderer: THREE.WebGLRenderer | undefined
        let stop: (() => void) | undefined
        function cleanup() {
            layer?.classList.remove('is-ready')
            canvas?.removeEventListener('webglcontextlost', cleanup)
            stop?.()
            stop = undefined
            renderer?.dispose()
            renderer = undefined
        }
        try {
            const context = canvas.getContext('webgl2', { alpha: true, antialias: true })
            if (!context) return
            renderer = new THREE.WebGLRenderer({ canvas, context, alpha: true, antialias: true })
            canvas.addEventListener('webglcontextlost', cleanup)
            stop = start(canvas, renderer, cleanup)
        } catch (error) {
            cleanup()
            console.warn('Using the static Home background', error)
        }
        return cleanup
    }, [])
    return <canvas ref={ref} />
}
