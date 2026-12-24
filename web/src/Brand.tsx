// The Fourlight sign: a light in 4 bands, one for each payment. public/icon.svg is the same drawing.
export function Sign() {
  return (
    <svg className="sign" viewBox="0 0 100 64" aria-hidden="true">
      <clipPath id="sign"><path d="M0 64C0-21 100-21 100 64Z" /></clipPath>
      <path clipPath="url(#sign)" d="M0 0h100v13H0zM0 17h100v13H0zM0 34h100v13H0zM0 51h100v13H0z" />
    </svg>
  );
}
