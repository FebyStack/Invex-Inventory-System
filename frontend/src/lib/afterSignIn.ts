/** The page somebody asked for before signing in. Anything but a page of Invex itself gives the start page. */
export const pageOf = (asked: unknown) => (typeof asked === 'string' && /^\/(?![/\\])[^\s\\]*$/.test(asked) && !/^\/login\b/.test(asked) ? asked : '/');
