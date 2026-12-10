import {
  SEGMENT_BASE,
  SEGMENT_IDLE,
  SEGMENT_SELECTED,
} from "@/components/utility-components/segmented-control-styles";
import type { ReviewFilter } from "@/utils/parsers/product-reviews";

const OPTIONS: { key: ReviewFilter; label: string }[] = [
  { key: "all", label: "All reviews" },
  { key: "verified", label: "Verified only" },
];

type ProductReviewFilterProps = {
  value: ReviewFilter;
  onChange: (value: ReviewFilter) => void;
};

/**
 * "All reviews | Verified only". A segmented control in the same style as
 * the review form's thumbs, 32px tall to match the sort Select next to it.
 * Not ARIA tabs: there are no tab panels, the same list is filtered.
 */
export default function ProductReviewFilter({
  value,
  onChange,
}: ProductReviewFilterProps) {
  return (
    <div
      role="group"
      aria-label="Filter reviews"
      // Arrives with the verified answer, so it fades in. Opacity only.
      className="grid w-full shrink-0 grid-cols-2 rounded-lg bg-gray-100 p-0.5 transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] sm:inline-grid sm:w-auto dark:bg-neutral-800 starting:opacity-0"
    >
      {OPTIONS.map((option) => {
        const isSelected = option.key === value;
        return (
          <button
            key={option.key}
            type="button"
            aria-pressed={isSelected}
            onClick={() => {
              if (!isSelected) onChange(option.key);
            }}
            className={`${SEGMENT_BASE} h-7 rounded-md px-3 whitespace-nowrap ${
              isSelected ? SEGMENT_SELECTED : SEGMENT_IDLE
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
