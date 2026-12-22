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
// networkMode always: ohne Netz soll eine Abfrage scheitern und den lokalen
// Stand zeigen — der Standard („online“) pausiert sie, und ein Kaltstart im
// Flugmodus bliebe für immer beim Laden stehen.
const queryClient = new QueryClient({
  defaultOptions: {
    mutations: { networkMode: 'always' },
    queries: { networkMode: 'always', refetchOnReconnect: true, staleTime: 2 * 60 * 1000, gcTime: 10 * 60 * 1000, refetchOnWindowFocus: false, retry: 1 },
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
