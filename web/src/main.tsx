// import { StrictMode } from 'react'
import { Buffer } from 'buffer'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// Polyfill Buffer for plotly.js
;(window as any).Buffer = Buffer

createRoot(document.getElementById('root')!).render(
  // Temporarily disabled StrictMode for debugging WebSocket state updates
  // <StrictMode>
    <App />
  // </StrictMode>,
)
