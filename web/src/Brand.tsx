// The Fourlight sign: a light in 4 bands, one for each payment. public/icon.svg is the same drawing.
export function Sign() {
  return (
    <svg className="sign" viewBox="0 0 100 64" aria-hidden="true">
      <clipPath id="sign"><path d="M0 64C0-21 100-21 100 64Z" /></clipPath>
      <g clipPath="url(#sign)">{[51, 34, 17, 0].map((y) => <path key={y} d={`M0 ${y}h100v13H0z`} />)}</g>
    </svg>
  );
}
