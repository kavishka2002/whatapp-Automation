import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { AppearanceProvider } from './appearance'
import './styles.css'
import './design-system.css'
import './premium.css'
import './appearance.css'
import './shortcuts.css'

ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><AppearanceProvider><App /></AppearanceProvider></React.StrictMode>)
