import { useState, type ComponentType, type ReactNode } from 'react';

export function JarvisButtonPreview({
  Block,
}: {
  Block: ComponentType<{ children: ReactNode; variant: 'default' | 'ghost'; 'aria-pressed': boolean; onClick: () => void }>;
}) {
  const [pressed, setPressed] = useState(false);
  return (
    <Block
      variant={pressed ? 'ghost' : 'default'}
      aria-pressed={pressed}
      onClick={() => setPressed(!pressed)}
    >
      Toggle preview
    </Block>
  );
}

export function JarvisComposerPreview({
  Block,
}: {
  Block: ComponentType<{
    selectedModel: string;
    onModelChange: (model: string) => void;
    onSend: (message: string) => void;
    isStreaming: boolean;
  }>;
}) {
  const [model, setModel] = useState('google/gemini-2.0-flash-001');
  const [message, setMessage] = useState('');
  return (
    <div className="w-full max-w-2xl">
      <Block selectedModel={model} onModelChange={setModel} onSend={setMessage} isStreaming={false} />
      {message && <output className="mt-3 block break-words px-4 text-sm text-foreground">{message}</output>}
    </div>
  );
}
