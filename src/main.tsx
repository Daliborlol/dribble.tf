import React from 'react'
import ReactDOM from 'react-dom/client'

import App from './App'
import { ErrorBoundary, FailurePanel } from '@components/Misc/ErrorBoundary'

import './index.scss'
import '@utils/debugBridge'
import '@pack/probes'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary
      name="dribble.tf"
      fallback={error => <FailurePanel className="h-screen" title="dribble.tf stopped working" error={error} />}
    >
      <App />
    </ErrorBoundary>
  </React.StrictMode>
)

// // If you want your app to work offline and load faster, you can change
// // unregister() to register() below. Note this comes with some pitfalls.
// // Learn more about service workers: https://bit.ly/CRA-PWA
// serviceWorker.unregister()
