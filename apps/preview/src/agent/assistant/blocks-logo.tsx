// Static transcription of src/blockbase-logo.svg (the sidebar logo). The iframe CSP blocks images and inline
// styles, so the shapes are inlined as JSX and the hop/look animation of the original is left out.
const PAPER = '#EDE7DA';
const INK = '#141414';
const ORANGE = '#FE6A00';

const BODY = [
  '10.73,10.73 26.18,10.73 29.27,7.64 13.82,7.64',
  '26.18,10.73 26.18,20 29.27,16.91 29.27,7.64',
  '26.18,20 29.27,20 32.36,16.91 29.27,16.91',
  '29.27,20 29.27,24.64 32.36,21.55 32.36,16.91',
  '29.27,24.64 32.36,24.64 35.45,21.55 32.36,21.55',
  '32.36,24.64 32.36,30.82 35.45,27.73 35.45,21.55',
  '29.27,30.82 29.27,37 32.36,33.91 32.36,27.73',
  '12.27,33.91 12.27,37 15.36,33.91 15.36,30.82',
  '4.55,24.64 7.64,24.64 10.73,21.55 7.64,21.55',
  '7.64,20 10.73,20 13.82,16.91 10.73,16.91',
  '10.73,10.73 26.18,10.73 26.18,20 29.27,20 29.27,24.64 32.36,24.64 32.36,30.82 29.27,30.82 29.27,37 24.64,37 24.64,33.91 12.27,33.91 12.27,37 7.64,37 7.64,30.82 4.55,30.82 4.55,24.64 7.64,24.64 7.64,20 10.73,20',
];
const HAT = [
  '15.36,6.09 21.55,6.09 24.64,3 18.45,3',
  '21.55,6.09 21.55,10.73 24.64,7.64 24.64,3',
  '15.36,6.09 21.55,6.09 21.55,10.73 15.36,10.73',
];

export function BlocksLogo({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 40 40" width="28" height="28" aria-hidden="true" focusable="false">
      <g stroke={INK} strokeWidth="0.6" strokeLinejoin="miter">
        {BODY.map((points) => <polygon key={points} points={points} fill={PAPER} />)}
        {HAT.map((points) => <polygon key={points} points={points} fill={ORANGE} />)}
        <rect x="13.82" y="14.59" width="3.09" height="3.09" fill={INK} stroke="none" />
        <rect x="14.75" y="14.9" width="1.24" height="1.24" fill={PAPER} stroke="none" />
        <rect x="20" y="14.59" width="3.09" height="3.09" fill={INK} stroke="none" />
        <rect x="20.93" y="14.9" width="1.24" height="1.24" fill={PAPER} stroke="none" />
      </g>
      <circle cx="33" cy="33" r="6" fill={ORANGE} stroke={INK} strokeWidth="3" />
    </svg>
  );
}
