/** Arkitect UI is the default catalog look; `?home=classic` shows the previous pages. */
export function arkitectMode() {
  return new URLSearchParams(window.location.search).get('home') !== 'classic';
}
