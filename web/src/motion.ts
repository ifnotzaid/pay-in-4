// True for people who turned animations off on their device.
export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
