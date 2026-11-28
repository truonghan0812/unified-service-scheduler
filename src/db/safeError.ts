export function pgError(err: unknown): { code?: string; constraint?: string } {
  if (typeof err !== 'object' || err === null) {
    return {};
  }
  const { code, constraint } = err as { code?: unknown; constraint?: unknown };
  return {
    code: typeof code === 'string' ? code : undefined,
    constraint: typeof constraint === 'string' ? constraint : undefined,
  };
}

export function safeError(err: unknown): { code?: string; constraint?: string; name?: string; message?: string } {
  const message = errorMessage(err);
  const { code, constraint } = pgError(err);
  if (code !== undefined) {
    return { code, ...(constraint !== undefined && { constraint }), ...(message !== undefined && { message }) };
  }
  const name = err instanceof Error ? err.name : typeof err;
  return { name, ...(message !== undefined && { message }) };
}

function errorMessage(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null) {
    return undefined;
  }
  const { message } = err as { message?: unknown };
  return typeof message === 'string' ? message : undefined;
}
