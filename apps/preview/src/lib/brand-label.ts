import { isSourceName } from '@blockbase/contracts';

export function brandLabel(value: string): string {
  return isSourceName(value) ? 'Arkitect' : value;
}

export function tagLabels(tags: string[]): string[] {
  return [...new Set(tags.map(brandLabel))];
}

export function tagPreview(tags: string[]): string {
  const labels = tagLabels(tags);
  const visible = labels.slice(0, 3).join(', ');
  return labels.length > 3 ? `${visible} +${labels.length - 3}` : visible;
}
