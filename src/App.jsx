import { createElement, useEffect, useState } from 'react'
import { Analytics } from '@vercel/analytics/react'
import Zap from './Zap'
import { StarknetProvider } from './lib/starknetConfig'
import LandingPage from './screens/LandingPage'

export default function App() {
  const [showLanding, setShowLanding] = useState(() => {
    try {
      return sessionStorage.getItem('zap:landing-seen') !== 'true'
    } catch {
      return true
    }
  })

  const enterGame = () => {
    try { sessionStorage.setItem('zap:landing-seen', 'true') } catch {}
    setShowLanding(false)
  }

  useEffect(() => {
    const onMessage = (event) => {
      if (event.origin === window.location.origin && event.data?.type === 'zap:enter-game') {
        enterGame()
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  if (showLanding) return createElement(LandingPage, { onEnter: enterGame })

  return createElement(
    StarknetProvider,
    null,
    createElement(Zap),
    createElement(Analytics),
  )
}
