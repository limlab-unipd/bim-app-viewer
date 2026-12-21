/// <reference types="vite/client" />
import { lazy, Suspense, useEffect, useState, type CSSProperties } from 'react'
import './HomeScene.css'

const HomeScene = lazy(() => import('./HomeScene').catch(() => ({ default: () => <></> })))
const title = 'VISUALIZE YOUR AEC DATA'
const letterDelayMs = 60
let introSeen = false

function getIntroDelay() {
    // A positive ?letterDelay=... replays the intro for timing tests.
    const previewDelay = Number(new URLSearchParams(window.location.search).get('letterDelay'))
    if (Number.isFinite(previewDelay) && previewDelay > 0) return previewDelay
    if (introSeen || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return 0
    return letterDelayMs
}

function useHomeIntro() {
    const [letterDelay] = useState(getIntroDelay)
    const [length, setLength] = useState(letterDelay ? 1 : title.length + 1)

    useEffect(() => {
        introSeen = true
        if (length > title.length) return

        // Schedule only the next character, so a slow WebGL frame can't skip letters.
        let frame = 0
        const timer = window.setTimeout(() => {
            frame = requestAnimationFrame(() => setLength(current => current + 1))
        }, letterDelay)
        return () => {
            window.clearTimeout(timer)
            cancelAnimationFrame(frame)
        }
    }, [length, letterDelay])

    return { length, playing: letterDelay > 0 }
}

function HomeIntro({ length }: { length: number }) {
    return (
        <header>
            <h1 className="pages-header home-title" aria-label={title}>
                {title.slice(0, length).split(' ').map((word, index) => (
                    <span key={index} aria-hidden="true">
                        {Array.from(word, (letter, position) => (
                            <span key={position} className="home-letter">{letter}</span>
                        ))}
                    </span>
                ))}
            </h1>
            {length > title.length && (
                <div className="home-description">
                    <p>Explore <strong>openBIM®</strong> standards and web technologies</p>
                    <p>transforming interconnected AEC <strong>data</strong> into</p>
                    <p>interactive and meaningful 3D <strong>visualizations</strong></p>
                </div>
            )}
        </header>
    )
}

export function HomePage() {
    const { length, playing } = useHomeIntro()
    const progress = Math.min(length / title.length, 1)

    return (
        <div className={playing ? 'home-page home-intro' : 'home-page'}>
            <div className="home-scene" aria-hidden="true" style={{ '--intro-progress': progress } as CSSProperties}>
                <Suspense fallback={null}><HomeScene /></Suspense>
            </div>

            <HomeIntro length={length} />
        </div>
    )
}
