const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
export const money = (minor: number) => usd.format(minor / 100);

export function day(iso: string, withYear = false): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US",
    { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", ...(withYear ? { year: "numeric" } : {}) });
}
export const daysUntil = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

// Server messages say "12.00 USD". Show them like the rest of the page.
export const dollars = (text: string) => text.replace(/([\d.]+) USD/g, "$$$1");
