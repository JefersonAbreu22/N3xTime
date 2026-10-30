import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import SessionQueryProvider from './components/SessionQueryProvider'
import App from './App'
import './index.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SessionQueryProvider>
      <App />
    </SessionQueryProvider>
  </StrictMode>,
)
