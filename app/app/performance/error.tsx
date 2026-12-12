'use client'
export default function PerformanceError({reset}:{reset:()=>void}){
  return <main><h1>Performance unavailable</h1><p>Your history could not be loaded.</p><button onClick={reset}>Try again</button></main>
}
