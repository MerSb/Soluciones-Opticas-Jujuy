import { useEffect, useState } from "react";
import type { ProductImageDto } from "@soluciones-opticas/shared";
import { ProductImage } from "./ProductImage";
import { ProductImageZoom } from "./ProductImageZoom";
import { CLOUDINARY_WIDTHS } from "../../lib/cloudinary";

// Real thumbnail switching (keyboard-accessible, aria-selected tabs)
// over real Cloudinary-delivered images — each thumbnail is its own
// `ProductImage`, so a demo/broken publicId on one thumbnail falls back
// to the placeholder independently, never breaking the whole gallery.
export function ProductGallery({
  images,
  fit = "cover",
}: {
  images: ProductImageDto[];
  /** "contain" for accessories: the whole product, never cropped. */
  fit?: "cover" | "contain";
}) {
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    setSelectedIndex(0);
  }, [images]);

  const selected = images[selectedIndex];

  // Phones (< sm): the photo is capped to 30 % of the screen height (the
  // whole photo stays visible, object-contain, never cropped) and the
  // thumbnails become a column beside it, so the price and the buy button
  // that follow stay in view without scrolling (RF-14 D-1).
  const hasThumbs = images.length > 1;
  return (
    <div
      className={
        hasThumbs ? "max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_2.75rem] max-sm:gap-2" : undefined
      }
    >
      {/* The selected photo, zoomable (hover lens + enlarged view).
          Keyed by photo so switching thumbnails or colors starts the
          zoom fresh on the new image. No photo: the plain placeholder. */}
      <div className="min-w-0">
        {selected ? (
          <ProductImageZoom
            key={selected.publicId}
            publicId={selected.publicId}
            alt={selected.alt}
            widths={CLOUDINARY_WIDTHS.detailMain}
            sizes="(min-width: 1024px) 50vw, 100vw"
            fit={fit}
            aspectRatio="var(--gallery-aspect, 1 / 1)"
            frameClassName="max-sm:max-h-[30svh]"
            imgClassName={fit === "cover" ? "max-lg:object-contain" : undefined}
            gallery={images.length > 1 ? { photos: images, index: selectedIndex } : undefined}
          />
        ) : (
          <ProductImage
            publicId={null}
            alt=""
            widths={CLOUDINARY_WIDTHS.detailMain}
            aspectRatio="var(--gallery-aspect, 1 / 1)"
            className="w-full rounded-lg max-sm:max-h-[30svh]"
            fit={fit}
            eager
          />
        )}
      </div>

      {images.length > 1 && (
        <div
          role="tablist"
          aria-label="Imágenes del producto"
          className="mt-3 flex gap-2 max-sm:mt-0 max-sm:flex-col max-sm:overflow-y-auto max-sm:[contain:size]"
        >
          {images.map((image, index) => (
            <button
              key={image.publicId}
              type="button"
              role="tab"
              aria-selected={index === selectedIndex}
              onClick={() => setSelectedIndex(index)}
              className={`h-16 w-16 shrink-0 overflow-hidden rounded-md border max-sm:h-11 max-sm:w-11 ${
                index === selectedIndex ? "border-primary" : "border-border"
              }`}
            >
              {/* The button is named by the sr-only text below; the
                  thumbnail itself is decorative (no repeated alt). */}
              <ProductImage
                publicId={image.publicId}
                alt=""
                widths={CLOUDINARY_WIDTHS.detailThumbnail}
                aspectRatio="1 / 1"
                className="h-full w-full"
                fit={fit}
              />
              <span className="sr-only">{image.alt}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
