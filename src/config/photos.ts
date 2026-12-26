/**
 * Límites comunes de las fotos que se suben al panel o al portal (PQR,
 * Mantenimiento): el navegador las reduce a JPEG dentro de estos límites y el
 * servidor lo vuelve a comprobar por su contenido. La base repite los mismos
 * números en sus `check`.
 */
export const PHOTO_MAX_BYTES = 300 * 1024;
export const PHOTO_MAX_SIDE = 1600;
