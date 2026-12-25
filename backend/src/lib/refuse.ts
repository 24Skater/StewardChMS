import type { Request, Response } from 'express'

/**
 * Refuses a request. A person who opened a single sign-on address in a browser
 * gets the sign-in page, which says why; everything else gets the JSON.
 */
export function refuse(
  req: Request,
  res: Response,
  status: number,
  body: unknown,
  // Relative, so it stays on the host that was asked.
  page = '/login?error=sso_closed'
): void {
  const signIn = /^\/api\/auth\/sso\//i.test(req.baseUrl + req.path)
  if (signIn && req.accepts(['json', 'html']) === 'html') res.redirect(page)
  else res.status(status).json(body)
}
