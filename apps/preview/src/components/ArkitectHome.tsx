import {
  AudioLines, Bot, Eye, GitPullRequest, MessageSquarePlus, MessagesSquare, PanelsTopLeft,
  SquareTerminal, Workflow, Activity, ArrowUpRight, BookOpen, Boxes, Columns3, GalleryHorizontal, LayoutPanelTop, ListChecks,
  MessageSquareQuote, PanelBottom, PanelTop, SlidersHorizontal, SquareDashed, type LucideIcon,
} from 'lucide-react';
import { ArkitectScope } from './arkitect-scope';
import { ArkitectButton } from './arkitect-ui/primitives/button';
import { categoryMark } from './category-mark';
import { useTheme } from './theme-provider';
import './arkitect-home.css';

const marks: Record<string, LucideIcon> = {
  'ai-composers': MessageSquarePlus, 'ai-voice': AudioLines, 'ai-prompt-controls': SquareTerminal,
  'ai-chat-layouts': PanelsTopLeft, 'ai-conversation': MessagesSquare, 'ai-agent-workflows': Workflow,
  'ai-review': GitPullRequest, 'ai-feedback': Activity, 'ai-eagle-eye-avatars': Eye, jarvis: Bot,
  controls: SlidersHorizontal, navigation: PanelTop, editorial: BookOpen, features: Boxes,
  footers: PanelBottom, forms: ListChecks, galleries: GalleryHorizontal, heroes: LayoutPanelTop,
  'social-proof': MessageSquareQuote, states: SquareDashed, cards: Columns3,
};

function Illustration({ category }: { category: string }) {
  const Icon = marks[category] ?? categoryMark(category);
  const accent = 'var(--accent-brand)';
  const steps = Array.from({ length: 13 }, (_, i) => i);
  return (
    <svg className="shelf-art" aria-hidden="true" viewBox="0 0 180 128" fill="none">
      {category === 'data-viz' ? (
        [18, 32, 27, 46, 66, 53, 35, 49, 75, 92, 70, 58, 81].map((h, i) => (
          <rect key={i} x={12 + i * 12} y={110 - h} width="8" height={h} rx="2"
            fill={i === 9 ? accent : 'currentColor'} opacity={i === 9 ? 1 : h / 118} />
        ))
      ) : category === 'media-maps' ? (
        <>
          {steps.map(i => (
            <path key={i} transform={`translate(${i * 6} ${i * 7 - 56})`}
              d="M-90 98 Q4 109 12 61 T90 45 T172 -10" stroke="currentColor" opacity=".38" />
          ))}
          <circle cx="100" cy="61" r="23" fill={accent} opacity=".18" />
          <circle cx="100" cy="61" r="9" fill={accent} stroke="var(--surface)" strokeWidth="3" />
        </>
      ) : category === 'motion-effects' ? (
        steps.map(i => (
          <ellipse key={i} cx="90" cy="64" rx="73" ry="23"
            transform={`rotate(${i * 11 - 60} 90 64)`} stroke={i === 3 ? accent : 'currentColor'}
            opacity={i === 3 ? 1 : .42} strokeWidth={i === 3 ? 3 : 1} />
        ))
      ) : category === 'typography' ? (
        <>
          <path d="M0 34H180 M0 99H180 M28 0V128 M150 0V128" stroke="currentColor" opacity=".24" strokeDasharray="3 3" />
          <text x="88" y="99" textAnchor="middle" fontSize="91" fontWeight="550" letterSpacing="-6" fill="currentColor">A<tspan fill={accent}>a</tspan></text>
        </>
      ) : (
        <g transform="translate(49 23)">
          {[2, 1, 0].map(i => (
            <Icon key={i} x={i * 14} y={-i * 6} size={82} strokeWidth={1}
              color={i ? 'currentColor' : accent} opacity={i ? .36 / i : 1} />
          ))}
        </g>
      )}
    </svg>
  );
}

type Group = {
  id: string;
  label: string;
  blockCount: number;
  items: { category: string; label: string; blocks: unknown[] }[];
};

export function ArkitectHome({ total, groups, bucket, onSelect, onOpenCategory }: {
  total: number;
  groups: Group[];
  bucket: string | null;
  onSelect: (id: string | null) => void;
  onOpenCategory: (id: string) => void;
}) {
  const { mode } = useTheme();
  return (
    <ArkitectScope theme={mode}>
      <div className="catalog-home ark-home">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h1>Blocks <span>{total}</span></h1>
          <a href={`./${window.location.hash}`} target="_blank" rel="noreferrer">
            View original <ArrowUpRight size={15} />
          </a>
        </header>
        <div className="mt-5 flex flex-wrap gap-2" role="group" aria-label="Show bucket">
          {[{ id: null, label: 'All', blockCount: total }, ...groups].map(({ id, label, blockCount }) => (
            <ArkitectButton key={id ?? 'all'} size="sm" variant={bucket === id ? 'accent' : 'outline'}
              aria-pressed={bucket === id} onClick={() => onSelect(id)}>
              {label} <span className="text-xs tabular-nums opacity-80">{blockCount}</span>
            </ArkitectButton>
          ))}
        </div>
        {groups.filter(group => !bucket || group.id === bucket).map(group => (
          <section key={group.id}>
            <h2>{group.label} <span>{group.blockCount} blocks</span></h2>
            <div className="shelf-grid">
              {group.items.map(({ category, label, blocks }) => (
                <button key={category} data-slot="arkitect-card" onClick={() => onOpenCategory(category)}>
                  <span className="shelf-copy">
                    <span data-slot="arkitect-card-title">{label}</span>
                    <span data-slot="arkitect-card-description">{blocks.length} {blocks.length === 1 ? 'block' : 'blocks'}</span>
                    <ArrowUpRight size={19} aria-hidden="true" />
                  </span>
                  <Illustration category={category} />
                </button>
              ))}
            </div>
          </section>
        ))}
        {!groups.length && <p className="mt-8">No categories yet.</p>}
      </div>
    </ArkitectScope>
  );
}
