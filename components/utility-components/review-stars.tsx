type ReviewStarsProps = {
  // Score on a 5 star scale. Math.round(stars) stars are lit.
  stars: number;
  // With a label the row is an image with that name. Without one it is hidden
  // from screen readers, for places that already describe the rating.
  label?: string;
  className?: string;
};

export default function ReviewStars({
  stars,
  label,
  className = "",
}: ReviewStarsProps) {
  const litStars = Math.round(stars);
  const a11yProps = label
    ? { role: "img", "aria-label": label }
    : { "aria-hidden": true };

  return (
    <div {...a11yProps} className={`flex gap-0.5 ${className}`}>
      {Array.from({ length: 5 }).map((_, i) => (
        <span
          key={i}
          aria-hidden="true"
          className={
            i < litStars
              ? "text-shopstr-purple dark:text-shopstr-yellow"
              : "text-gray-300 dark:text-gray-600"
          }
        >
          ★
        </span>
      ))}
    </div>
  );
}
