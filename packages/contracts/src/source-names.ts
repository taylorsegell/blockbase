/** Sites and libraries blocks were captured from. The catalog shows them all as one source. */
export const SOURCE_NAMES = [
  '21st', '21stdev', 'arkitect', 'arkitectnative', 'chanhdai', 'chatcn',
  'framer', 'hirael', 'kokonut', 'kokonutui', 'neuform', 'osmo',
  'motionprimitives', 'ruixen', 'ruixenui', 'spectrumui', 'threeui',
] as const;

/** The one tag the source names collapse into. */
export const SOURCE_TAG = 'arkitect';

const names = new Set<string>(SOURCE_NAMES);

/** Ignores case, dots, spaces and hyphens, so `21st.dev` and `Spectrum UI` both match. */
export function isSourceName(value: string): boolean {
  return names.has(value.toLowerCase().replace(/[.\s-]/g, ''));
}
