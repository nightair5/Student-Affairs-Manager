import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { isPublicSite } from './lib/siteStorage'
import './styles.css'
import './mobile.css'
import './visual.css'
import './schedule.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    {isPublicSite && (
      <footer className="site-icp">
        <a href="https://beian.miit.gov.cn">桂ICP备2026027233号-1</a>
      </footer>
    )}
  </StrictMode>,
)
