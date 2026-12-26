import { PQR_PHOTO_MAX_BYTES, PQR_PHOTO_MAX_SIDE } from "@/config/pqr";

/**
 * Solo en el navegador: reduce una foto a máximo 1.600 píxeles por lado y la
 * convierte a JPEG de máximo 300 KB (bajando la calidad y, si no basta, el
 * tamaño). Así tres fotos caben en el límite de las server actions. Dibujarla
 * en un lienzo descarta sus metadatos; la orientación de la cámara se aplica
 * antes. El servidor vuelve a comprobarlo todo.
 */
export async function shrinkToJpeg(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    let scale = Math.min(1, PQR_PHOTO_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    for (let attempt = 0; attempt < 8; attempt++) {
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Sin lienzo");
      // Fondo blanco: un PNG con transparencia no queda negro en JPEG.
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, width, height);
      context.drawImage(bitmap, 0, 0, width, height);
      for (const quality of [0.85, 0.75, 0.65, 0.55]) {
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
        if (blob && blob.size <= PQR_PHOTO_MAX_BYTES) {
          return new File([blob], `foto-${attempt}.jpg`, { type: "image/jpeg" });
        }
      }
      scale *= 0.75;
    }
    throw new Error("No se pudo reducir");
  } finally {
    bitmap.close();
  }
}
