// The character someone switched to, for when they come back from another
// section. Only for half a day: after that the one played last is the better
// guess. It holds the site's own id, which is worth nothing to anyone else.
export const CHARACTER_COOKIE = "wf_character";

export const characterCookie = (id: string): string => `${CHARACTER_COOKIE}=${encodeURIComponent(id)}; Path=/gear; Max-Age=43200; SameSite=Lax`;
