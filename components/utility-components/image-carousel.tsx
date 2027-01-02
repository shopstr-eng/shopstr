import { useEffect, useRef, useState } from "react";
import { Carousel } from "react-responsive-carousel";
import "react-responsive-carousel/lib/styles/carousel.min.css";
import { ChevronLeftIcon, ChevronRightIcon } from "@heroicons/react/24/outline";
import { Image } from "@heroui/react";
import { buildSrcSet } from "@/utils/images";
import { useRouter } from "next/router";
import { PREVNEXTBUTTONSTYLES } from "@/utils/STATIC-VARIABLES";
import RestrictedMedia from "@/components/age-restriction/restricted-media";

interface ImageCarouselProps {
  images: string[];
  productTitle?: string;
  classname?: string;
  showThumbs?: boolean;
  fixedHeight?: boolean;
  priority?: boolean;
  restrictionProduct?: {
    pubkey: string;
    ageRestriction?: 18 | 21;
    contentWarning?: boolean;
  };
}

const NO_IMAGE_PLACEHOLDER = "/no-image-placeholder.png";
const SVG_IMAGE = /\.svg(?:$|[?#])|^data:image\/svg/i;

// A listing's image can be dead (the seller's host is down, or the file was
// removed). Without this the card shows an empty box. HeroUI's Image does not
// pass onError to the img element when `as` is set, so listen on the element.
function CarouselImage({
  src,
  alt,
  className,
  eager,
  highPriority,
}: {
  src: string;
  alt: string;
  className: string;
  eager: boolean;
  highPriority: boolean;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const failed = failedSrc === src;

  useEffect(() => {
    const image = imageRef.current;
    if (!image || failed) return;
    const onError = () => setFailedSrc(src);
    image.addEventListener("error", onError);
    // The browser may have given up before this ran (server-rendered page).
    // An SVG without a set size also reports a width of 0, so leave those.
    if (
      image.complete &&
      image.naturalWidth === 0 &&
      image.currentSrc &&
      !SVG_IMAGE.test(image.currentSrc)
    ) {
      onError();
    }
    return () => image.removeEventListener("error", onError);
  }, [src, failed]);

  return (
    <Image
      ref={imageRef}
      src={failed ? NO_IMAGE_PLACEHOLDER : src}
      // A srcset would make the browser ask for the broken image again
      srcSet={failed ? undefined : buildSrcSet(src)}
      className={className}
      alt={alt}
      radius="none"
      // `as` skips HeroUI's preloader so native lazy loading can work
      as="img"
      loading={eager ? "eager" : "lazy"}
      fetchPriority={highPriority ? "high" : undefined}
      decoding="async"
      style={{
        width: "100%",
        height: "100%",
      }}
      disableSkeleton={true}
    />
  );
}

export default function ImageCarousel({
  images,
  productTitle = "",
  classname = "",
  showThumbs = false,
  fixedHeight = true,
  priority = false,
  restrictionProduct,
}: ImageCarouselProps) {
  const router = useRouter();

  const containerClass = `flex items-center justify-center ${classname}`;

  const imageClass = fixedHeight
    ? "h-full w-full object-cover rounded-xl transition-transform duration-300 ease-in-out hover:scale-105"
    : "w-full object-cover rounded-xl";

  const displayImages = () => {
    if (!images || images.length === 0) {
      return [
        <div className={containerClass} key="no-image">
          <Image
            src={NO_IMAGE_PLACEHOLDER}
            className={imageClass}
            alt="No image placeholder"
          />
        </div>,
      ];
    }

    return images.map((image, index) => {
      const imageNode = (
        <CarouselImage
          src={image}
          alt={
            productTitle
              ? `${productTitle} — image ${index + 1}`
              : `Product image ${index + 1}`
          }
          className={imageClass}
          eager={priority && index === 0}
          highPriority={priority && index === 0}
        />
      );
      return (
        <div className={containerClass} key={`image-${index}`}>
          {restrictionProduct ? (
            <RestrictedMedia
              product={restrictionProduct}
              className="h-full w-full"
            >
              {imageNode}
            </RestrictedMedia>
          ) : (
            imageNode
          )}
        </div>
      );
    });
  };

  return (
    <Carousel
      showArrows={images && images.length > 1}
      showStatus={false}
      showIndicators={router.pathname !== "/" && images.length > 1}
      showThumbs={showThumbs}
      infiniteLoop
      preventMovementUntilSwipeScrollTolerance
      swipeScrollTolerance={50}
      renderArrowPrev={(onClickHandler, hasPrev, label) =>
        hasPrev && (
          <button
            className={`left-4 ${PREVNEXTBUTTONSTYLES}`}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onClickHandler();
            }}
            title={label}
            aria-label={label}
          >
            <ChevronLeftIcon className="h-6 w-6 text-black dark:text-white" />
          </button>
        )
      }
      renderArrowNext={(onClickHandler, hasNext, label) =>
        hasNext && (
          <button
            className={`right-4 ${PREVNEXTBUTTONSTYLES}`}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onClickHandler();
            }}
            title={label}
            aria-label={label}
          >
            <ChevronRightIcon className="h-6 w-6 text-black dark:text-white" />
          </button>
        )
      }
      renderIndicator={(onClickHandler, isSelected, index) => {
        const base = "inline-block w-3 h-3 rounded-full mx-1 cursor-pointer";
        const imageLabel = productTitle
          ? `${productTitle} — image ${index + 1} of ${images.length}`
          : `Image ${index + 1} of ${images.length}`;
        return (
          <li
            key={index}
            className={
              isSelected
                ? `${base} bg-blue-500`
                : `${base} bg-gray-300 hover:bg-gray-500`
            }
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onClickHandler(e);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                e.stopPropagation();
                onClickHandler(
                  e.key === " " ? ({ key: "Enter" } as React.KeyboardEvent) : e
                );
              }
            }}
            title={imageLabel}
            aria-label={imageLabel}
            aria-current={isSelected ? true : undefined}
            role="button"
            tabIndex={0}
          />
        );
      }}
    >
      {displayImages()}
    </Carousel>
  );
}
