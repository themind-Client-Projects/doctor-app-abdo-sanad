/**
 * Can `next/image` optimise this address?
 *
 * Banners and offers take any https link the admin pastes, and `next/image`
 * refuses a host that is not in next.config: the whole home page fell to the
 * error screen in development, and the picture was broken in production. Such
 * an image is passed through as it is (`unoptimized`); our own files under
 * /public keep being resized for the phone.
 */
export const isOwnImage = (src: string): boolean => src.startsWith("/") && !src.includes("?");
