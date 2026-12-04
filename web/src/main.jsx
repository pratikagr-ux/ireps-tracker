import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';

// Show any crash directly on screen instead of a blank page.
class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(e) { return { error: e }; }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 40, fontFamily: 'monospace', color: '#dc2626', background: '#fef2f2', minHeight: '100vh' }}>
          <h2>⚠ App Error</h2>
          <p style={{ marginTop: 12, fontSize: 14 }}>{this.state.error.message}</p>
          <pre style={{ marginTop: 16, fontSize: 12, whiteSpace: 'pre-wrap', color: '#374151' }}>
            {this.state.error.stack}
          </pre>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')).render(
  <ErrorBoundary><App /></ErrorBoundary>
);

// Registers the Alert-rule push-notification service worker (see
// public/sw.js) -- harmless no-op in browsers/contexts without the API
// (older Safari, non-HTTPS dev origins other than localhost). BASE_URL
// (not a hardcoded '/sw.js') matters because vite.config.js serves prod
// under '/ireps-tracker/' but dev at '/' -- registering at the wrong path
// would scope the worker to the wrong subtree.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => { /* not fatal -- Alerts tab just can't enable push */ });
  });
}
