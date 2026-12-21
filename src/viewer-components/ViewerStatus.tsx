export type ViewerState = 'loading' | 'ready' | 'webgl' | 'failed'

export function ViewerStatus({ state }: { state: ViewerState }) {
    if (state === 'ready') return null
    const loading = state === 'loading'
    const webgl = state === 'webgl'
    return (
        <div className="viewer-status" role={loading ? 'status' : 'alert'}>
            <svg viewBox="0 0 80 80" width="80" height="80" aria-hidden="true">
                {[52, 39, 26].map(y => (
                    <path key={y} d={`M40 ${y - 16} l32 16 -32 16 -32 -16 Z`} />
                ))}
            </svg>
            {loading ? <p>Loading Costs Viewer…</p> : (
                <>
                    <h2>{webgl ? 'WebGL 2 is unavailable' : 'Could not start the viewer'}</h2>
                    <p>{webgl
                        ? 'The 3D viewer requires WebGL 2. Enable hardware acceleration in your browser or try another browser or device.'
                        : 'Check your connection and reload the page to try again.'}</p>
                    <button type="button" onClick={() => window.location.reload()}>Reload viewer</button>
                </>
            )}
        </div>
    )
}
