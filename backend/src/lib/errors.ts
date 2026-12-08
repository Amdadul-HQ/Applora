export class AppError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (message: string, details?: unknown) => new AppError(400, "bad_request", message, details);
export const unauthorized = (message = "Please log in.") => new AppError(401, "unauthorized", message);
export const forbidden = (message: string) => new AppError(403, "forbidden", message);
export const notFound = (what = "Resource") => new AppError(404, "not_found", `${what} not found.`);
export const conflict = (message: string) => new AppError(409, "conflict", message);
export const planLimit = (message: string) => new AppError(402, "plan_limit", message);
export const tooMany = (message: string) => new AppError(429, "rate_limited", message);
export const unverified = (email: string, hint?: string) =>
  new AppError(
    403,
    "email_unverified",
    `Confirm your email address first. We sent a link to ${email}; you can ask for a new one at the top of the page.${hint ? ` ${hint}` : ""}`,
  );
export const notConfigured = (message: string) => new AppError(503, "not_configured", message);
