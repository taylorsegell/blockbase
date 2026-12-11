import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { ThemeProvider } from '@/components/theme-provider';
import './index.css';
import './styles/themes/index.css';

// `?frame=<componentId>` renders one block for the preview lightbox. Both branches
// are dynamic imports so a frame never loads the catalog app.
const frameMode = new URLSearchParams(window.location.search).get('frame') !== null;
const Screen = frameMode
  ? lazy(() => import('./render/BlockFrame').then((m) => ({ default: m.BlockFrame })))
  : lazy(() => import('./App').then((m) => ({ default: m.App })));

function Root() {
  return (
    <StrictMode>
      <ThemeProvider>
        <Suspense fallback={null}>
          <Screen />
        </Suspense>
      </ThemeProvider>
    </StrictMode>
  );
}

createRoot(document.getElementById('root')!).render(<Root />);
