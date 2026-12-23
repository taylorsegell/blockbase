import { createRoot } from 'react-dom/client';
import { ArkitectScope } from '@/components/arkitect-scope';
import { ArkitectButton } from '@/components/arkitect-ui/primitives/button';
import { ArkitectInput } from '@/components/arkitect-ui/primitives/input';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <div className="mx-auto max-w-3xl px-5 py-10">
    <h1 className="mb-6 text-2xl font-semibold">Scoped controls</h1>
    {(['light', 'dark'] as const).map((theme) => (
      <section key={theme} data-theme={`arkitect-${theme}`}
        className={`${theme} grid gap-6 bg-background p-6 text-foreground sm:grid-cols-2`}>
        <div>
          <h2 className="mb-3 text-sm font-medium">Blockbase · {theme}</h2>
          <div className="flex items-center gap-2">
            <Input aria-label={`Blockbase ${theme}`} placeholder="Filter blocks" />
            <Button onClick={(e) => e.currentTarget.parentElement?.querySelector('input')?.focus()}>Focus</Button>
          </div>
        </div>
        <div>
          <h2 className="mb-3 text-sm font-medium">Arkitect · {theme}</h2>
          <ArkitectScope theme={theme}>
            <div className="flex items-center gap-2">
              <ArkitectInput aria-label={`Arkitect ${theme}`} placeholder="Filter blocks" />
              <ArkitectButton variant="accent" onClick={(e) => e.currentTarget.parentElement?.querySelector('input')?.focus()}>Focus</ArkitectButton>
            </div>
          </ArkitectScope>
        </div>
      </section>
    ))}
  </div>,
);
