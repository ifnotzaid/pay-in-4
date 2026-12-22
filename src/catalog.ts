// A made-up shop and made-up shoppers. Prices live on the server, so the browser cannot choose them.
export const SHOP_CURRENCY = "USD";

export const PRODUCTS = [
  { id: "mushroom", name: "Porcini", kind: "Table lamp", price: 6400 },
  { id: "globe", name: "Full Moon", kind: "Bedside lamp", price: 8950 },
  { id: "arc", name: "Long Reach", kind: "Floor lamp", price: 18500 },
  { id: "cone", name: "Desk Shift", kind: "Work lamp", price: 11999 },
  { id: "stack", name: "Totem", kind: "Statement lamp", price: 32000 },
] as const;

// `history` is what they did before this demo. Payments made in the demo are added to it.
export const CUSTOMERS = [
  { id: "wren", name: "Wren", about: "First order ever", history: { onTime: 0, late: 0 } },
  { id: "juno", name: "Juno", about: "8 past payments, all on time", history: { onTime: 8, late: 0 } },
  { id: "otis", name: "Otis", about: "Has a late payment at another shop", history: { onTime: 3, late: 1 } },
] as const;
