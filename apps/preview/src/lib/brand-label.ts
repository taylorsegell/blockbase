const brands = new Set([
  '21st', '21stdev', 'arkitect', 'arkitectnative', 'chanhdai', 'chatcn',
  'framer', 'hirael', 'kokonut', 'kokonutui', 'neuform', 'osmo',
  'motionprimitives', 'ruixen', 'ruixenui', 'spectrumui', 'threeui',
]);

export function brandLabel(value: string): string {
  const key = value.toLowerCase().replace(/[.\s-]/g, '');
  return brands.has(key) ? 'Arkitect' : value;
}

export function tagLabels(tags: string[]): string[] {
  return [...new Set(tags.map(brandLabel))];
}

export function tagPreview(tags: string[]): string {
  const labels = tagLabels(tags);
  const visible = labels.slice(0, 3).join(', ');
  return labels.length > 3 ? `${visible} +${labels.length - 3}` : visible;
}
