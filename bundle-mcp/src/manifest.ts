// The manifest is what `scan` writes and `serve` reads. Keep it plain JSON.

export interface Endpoint {
  /** HTTP method, upper case. `GET` when the bundle gave no hint (see `methodGuessed`). */
  method: string;
  methodGuessed: boolean;
  /** Path or absolute URL with `{name}` placeholders, without the query string. */
  url: string;
  pathParams: string[];
  /** Query parameter names seen in the URL or in a `params: {...}` object. */
  query: string[];
  /** Top-level JSON body keys seen in `JSON.stringify({...})` or an axios data object. */
  bodyKeys: string[];
  /** How it was found: fetch, axios, xhr, request-object, beacon, literal. */
  via: string[];
  /** Script URLs it was found in. */
  sources: string[];
}

export interface GraphQLOperation {
  name: string;
  type: "query" | "mutation" | "subscription";
  document: string;
  variables: { name: string; type: string }[];
  sources: string[];
}

export interface Manifest {
  tool: "bundle-mcp";
  version: 1;
  site: string;
  origin: string;
  scannedAt: string;
  files: string[];
  /** Absolute `baseURL`s found in client configs (axios.create etc.). */
  baseUrls: string[];
  graphqlEndpoint?: string;
  endpoints: Endpoint[];
  graphql: GraphQLOperation[];
}
