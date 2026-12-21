import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter } from 'react-router-dom'
import './index.css'
import { initTheme } from './lib/theme.js'
import { ToastProvider } from './context/ToastContext.jsx'
import App from './App.jsx'

initTheme()

// iOS Safari zeigt :active erst mit einem touchstart-Listener — ohne ihn kommt
// das Drück-Feedback der Buttons zu spät oder gar nicht.
document.addEventListener('touchstart', () => {}, { passive: true })

// Akku: kein Refetch-Sturm beim Entsperren; Mutationen invalidieren gezielt.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 2 * 60 * 1000, gcTime: 10 * 60 * 1000, refetchOnWindowFocus: false, retry: 1 },
  },
})

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
)
