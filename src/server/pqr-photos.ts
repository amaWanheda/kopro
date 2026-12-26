import "server-only";

import { PQR_MAX_PHOTOS } from "@/config/pqr";

import { type CleanPhoto, cleanJpeg, cleanPhotoList } from "./photos";

/** Fotos de una PQR: la limpieza común (`./photos`) con el máximo de la PQR. */
export { type CleanPhoto, cleanJpeg };

/** Valida la cantidad y cada foto; devuelve las copias limpias, en el mismo orden. */
export function cleanPhotos(photos: readonly Buffer[]): CleanPhoto[] {
  return cleanPhotoList(photos, PQR_MAX_PHOTOS);
}
