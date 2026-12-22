export const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code;
