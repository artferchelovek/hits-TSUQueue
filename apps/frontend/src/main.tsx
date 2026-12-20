import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './app/App';
import { QueryProvider, SocketProvider } from './app/providers';
import './shared/styles/tokens.css';
import './shared/styles/base.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryProvider>
      <SocketProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </SocketProvider>
    </QueryProvider>
  </StrictMode>,
);
