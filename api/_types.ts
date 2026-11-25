// Local request/response type shim for API handlers.
//
// These handlers run on Express (see server.ts: `app.all(route, (req, res) => handler(...))`)
// and were originally typed with @vercel/node's VercelRequest/VercelResponse. We no longer
// depend on @vercel/node (it pulled vulnerable transitive deps and its Vercel-serverless
// runtime is unused — the app is served by Express on Railway). These minimal structural
// types preserve the handler signatures without the dependency.
//
// Runtime objects are Express's Request/Response; server.ts bridges them via `as any`.

export interface VercelRequest {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  query: Record<string, string | string[] | undefined>;
  cookies: Record<string, string>;
  body: any;
  [key: string]: any;
}

export interface VercelResponse {
  status(statusCode: number): VercelResponse;
  send(body: any): VercelResponse;
  json(jsonBody: any): VercelResponse;
  setHeader(name: string, value: string | number | readonly string[]): VercelResponse;
  end(chunk?: any): VercelResponse;
  redirect(statusOrUrl: string | number, url?: string): VercelResponse;
  [key: string]: any;
}
