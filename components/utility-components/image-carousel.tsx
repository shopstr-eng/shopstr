import { Carousel } from "react-responsive-carousel";
import "react-responsive-carousel/lib/styles/carousel.min.css";
import { ChevronLeftIcon, ChevronRightIcon } from "@heroicons/react/24/outline";
import { Image } from "@heroui/react";
import { buildSrcSet } from "@/utils/images";
import { useRouter } from "next/router";
import { PREVNEXTBUTTONSTYLES } from "@/utils/STATIC-VARIABLES";

interface ImageCarouselProps {
  images: string[];
  productTitle?: string;
  classname?: string;
  showThumbs?: boolean;
  fixedHeight?: boolean;
  priority?: boolean;
}

export default function ImageCarousel({
  images,
  productTitle = "",
  classname = "",
  showThumbs = false,
  fixedHeight = true,
  priority = false,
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
            src="/no-image-placeholder.png"
            className={imageClass}
            alt="No image placeholder"
          />
        </div>,
      ];
    }

    return images.map((image, index) => (
      <div className={containerClass} key={`image-${index}`}>
        <Image
          src={image}
          srcSet={buildSrcSet(image)}
          className={imageClass}
          alt={
            productTitle
              ? `${productTitle} — image ${index + 1}`
              : `Product image ${index + 1}`
          }
          radius="none"
          // `as` skips HeroUI's preloader so native lazy loading can work
          as="img"
          loading={priority && index === 0 ? "eager" : "lazy"}
          fetchPriority={priority && index === 0 ? "high" : undefined}
          decoding="async"
          style={{
            width: "100%",
            height: "100%",
          }}
          disableSkeleton={true}
        />
      </div>
    ));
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
