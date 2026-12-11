import { aiChatSectionLabel } from '@blockbase/contracts';
import { EAGLE_EYE_AVATAR_CATEGORY } from '../lib/buckets';
import {
  BarChart3,
  CircleUserRound,
  CreditCard,
  FolderTree,
  Globe2,
  HelpCircle,
  Layers,
  LayoutDashboard,
  LayoutTemplate,
  MessageSquare,
  MousePointer2,
  Navigation,
  Sparkles,
  Square,
  Type,
  type LucideIcon,
} from 'lucide-react';

const CATEGORY_MARK: Record<string, LucideIcon> = {
  [EAGLE_EYE_AVATAR_CATEGORY]: FolderTree,
  'ai-avatars': CircleUserRound,
  'ai-chats': MessageSquare,
  'ai-parts': MessageSquare,
  'ai-screens': LayoutDashboard,
  'ai-signals': Sparkles,
  animation: Sparkles,
  backgrounds: Layers,
  buttons: Square,
  'calls-to-action': LayoutTemplate,
  cards: CreditCard,
  carousels: LayoutTemplate,
  'charts-data-viz': BarChart3,
  clients: Layers,
  contact: MessageSquare,
  cursors: MousePointer2,
  dashboards: LayoutDashboard,
  docks: Navigation,
  'empty-states': Square,
  faqs: HelpCircle,
  features: LayoutTemplate,
  'file-trees': FolderTree,
  footers: LayoutTemplate,
  forms: LayoutTemplate,
  galleries: LayoutTemplate,
  heroes: LayoutTemplate,
  icons: Sparkles,
  jarvis: FolderTree,
  lists: Layers,
  maps: Globe2,
  menus: Navigation,
  'pricing-sections': CreditCard,
  progress: BarChart3,
  sidebars: Navigation,
  tags: Type,
  'team-sections': Layers,
  testimonials: MessageSquare,
  texts: Type,
  timelines: BarChart3,
  toggles: Square,
  videos: LayoutTemplate,
};

const CATEGORY_LABEL: Record<string, string> = {
  [EAGLE_EYE_AVATAR_CATEGORY]: 'EagleEye',
  'ai-signals': 'Signals',
  'ai-parts': 'Chat Parts',
  'ai-screens': 'Chat Screens',
};

export function categoryLabel(name: string) {
  const aiLabel = aiChatSectionLabel(name);
  if (aiLabel) return aiLabel;
  if (CATEGORY_LABEL[name]) return CATEGORY_LABEL[name];
  return name
    .split('-')
    .map((word) => (word === 'ai' ? 'AI' : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ');
}

export function categoryMark(name: string): LucideIcon {
  return CATEGORY_MARK[name] ?? Layers;
}
