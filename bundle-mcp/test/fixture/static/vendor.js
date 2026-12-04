export const QUERY=`query GetProduct($id: ID!, $currency: String) { product(id: $id) { id name price(currency: $currency) } }`;
export function search(q){return fetch(`/api/search?q=${q}&limit=${10}`)}
export const ping=()=>navigator.sendBeacon("/api/telemetry",JSON.stringify({e:1}));
