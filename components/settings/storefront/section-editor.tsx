import { useState } from "react";
import { Input, Textarea } from "@heroui/react";
import {
  ChevronUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  TrashIcon,
} from "@heroicons/react/24/outline";
import { StorefrontSection, StorefrontSectionType } from "@/utils/types/types";
import { FileUploaderButton } from "@/components/utility-components/file-uploader";

const SECTION_LABELS: Record<StorefrontSectionType, string> = {
  hero: "Hero Banner",
  about: "About",
  story: "Our Story",
  products: "Products",
  testimonials: "Testimonials",
  faq: "FAQ",
  ingredients: "Ingredients",
  comparison: "Comparison",
  text: "Text Block",
  image: "Image",
  contact: "Contact Info",
  reviews: "Reviews",
};

interface SectionEditorProps {
  section: StorefrontSection;
  onChange: (updated: StorefrontSection) => void;
  onRemove: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  isFirst: boolean;
  isLast: boolean;
}

export default function SectionEditor({
  section,
  onChange,
  onRemove,
  onMoveUp,
  onMoveDown,
  isFirst,
  isLast,
}: SectionEditorProps) {
  const [expanded, setExpanded] = useState(false);

  const update = (fields: Partial<StorefrontSection>) =>
    onChange({ ...section, ...fields });

  const enabled = section.enabled !== false;
  const borderClass = enabled
    ? "border-gray-400 dark:border-gray-500"
    : "border-gray-200 dark:border-gray-700";

  return (
    <div
      className={`rounded-lg border-2 ${borderClass} bg-light-fg dark:bg-dark-fg`}
    >
      <div className="flex items-center gap-2 p-3">
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="flex flex-1 items-center gap-2 text-left"
        >
          <ChevronRightIcon
            className={`text-light-text dark:text-dark-text h-4 w-4 flex-shrink-0 transition-transform ${
              expanded ? "rotate-90" : ""
            }`}
          />
          <span className="text-light-text dark:text-dark-text text-sm font-bold">
            {SECTION_LABELS[section.type]}
          </span>
          {section.heading && (
            <span className="truncate text-xs text-gray-400 dark:text-gray-500">
              — {section.heading}
            </span>
          )}
        </button>
        <label className="flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => update({ enabled: e.target.checked })}
            className="h-3 w-3"
          />
          On
        </label>
        <button
          type="button"
          onClick={onMoveUp}
          disabled={isFirst}
          className="text-light-text dark:text-dark-text rounded p-1 hover:bg-gray-100 disabled:opacity-30 dark:hover:bg-gray-700"
        >
          <ChevronUpIcon className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onMoveDown}
          disabled={isLast}
          className="text-light-text dark:text-dark-text rounded p-1 hover:bg-gray-100 disabled:opacity-30 dark:hover:bg-gray-700"
        >
          <ChevronDownIcon className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onRemove}
          className="rounded p-1 text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30"
        >
          <TrashIcon className="h-4 w-4" />
        </button>
      </div>

      {expanded && (
        <div className="dark:border-dark-fg space-y-3 border-t-2 border-gray-200 p-3">
          {/* Common fields for most sections */}
          {section.type !== "image" && section.type !== "reviews" && (
            <Input
              variant="bordered"
              size="sm"
              label="Heading"
              value={section.heading || ""}
              onChange={(e) => update({ heading: e.target.value })}
            />
          )}

          {["hero", "about", "story", "text", "contact"].includes(
            section.type
          ) && (
            <Textarea
              variant="bordered"
              size="sm"
              label={section.type === "hero" ? "Subheading" : "Body Text"}
              minRows={2}
              value={
                section.type === "hero"
                  ? section.subheading || ""
                  : section.body || ""
              }
              onChange={(e) =>
                update(
                  section.type === "hero"
                    ? { subheading: e.target.value }
                    : { body: e.target.value }
                )
              }
            />
          )}

          {/* Image upload for relevant sections */}
          {["hero", "about", "story"].includes(section.type) && (
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400">
                Image
              </label>
              {section.image && (
                <img
                  src={section.image}
                  alt=""
                  className="mb-2 h-24 w-full rounded object-cover"
                />
              )}
              <FileUploaderButton
                className="text-light-text dark:border-dark-fg dark:text-dark-text rounded border border-black px-3 py-1.5 text-xs font-bold"
                imgCallbackOnUpload={(url) => update({ image: url })}
              >
                {section.image ? "Change Image" : "Upload Image"}
              </FileUploaderButton>
              {section.image && (
                <button
                  type="button"
                  onClick={() => update({ image: undefined })}
                  className="ml-2 text-xs text-red-500"
                >
                  Remove
                </button>
              )}
            </div>
          )}

          {/* Image position for sections with side-by-side layout */}
          {["about", "story"].includes(section.type) && (
            <div className="flex gap-2">
              <label className="text-xs text-gray-500 dark:text-gray-400">
                Image Position:
              </label>
              {(["left", "right"] as const).map((pos) => (
                <label
                  key={pos}
                  className="text-light-text dark:text-dark-text flex items-center gap-1 text-xs"
                >
                  <input
                    type="radio"
                    checked={(section.imagePosition || "right") === pos}
                    onChange={() => update({ imagePosition: pos })}
                  />
                  {pos.charAt(0).toUpperCase() + pos.slice(1)}
                </label>
              ))}
            </div>
          )}

          {/* Hero-specific fields */}
          {section.type === "hero" && (
            <>
              <div className="grid grid-cols-2 gap-2">
                <Input
                  variant="bordered"
                  size="sm"
                  label="CTA Button Text"
                  value={section.ctaText || ""}
                  onChange={(e) => update({ ctaText: e.target.value })}
                />
                <Input
                  variant="bordered"
                  size="sm"
                  label="CTA Button Link"
                  value={section.ctaLink || ""}
                  onChange={(e) => update({ ctaLink: e.target.value })}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-gray-500 dark:text-gray-400">
                  Overlay Opacity: {section.overlayOpacity ?? 40}%
                </label>
                <input
                  type="range"
                  min={0}
                  max={90}
                  step={5}
                  value={section.overlayOpacity ?? 40}
                  onChange={(e) =>
                    update({ overlayOpacity: parseInt(e.target.value) })
                  }
                  className="w-full"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                <input
                  type="checkbox"
                  checked={!!section.fullWidth}
                  onChange={(e) => update({ fullWidth: e.target.checked })}
                />
                Full Width
              </label>
            </>
          )}

          {/* Products section */}
          {section.type === "products" && (
            <>
              <Input
                variant="bordered"
                size="sm"
                label="Subheading"
                value={section.subheading || ""}
                onChange={(e) => update({ subheading: e.target.value })}
              />
              <div className="flex gap-3">
                <div className="flex-1">
                  <label className="mb-1 block text-xs text-gray-500 dark:text-gray-400">
                    Layout
                  </label>
                  <select
                    className="bg-light-fg text-light-text dark:bg-dark-fg dark:text-dark-text w-full rounded border border-gray-300 p-1.5 text-xs dark:border-gray-600"
                    value={section.productLayout || "grid"}
                    onChange={(e) =>
                      update({
                        productLayout: e.target.value as
                          "grid" | "list" | "featured",
                      })
                    }
                  >
                    <option value="grid">Grid</option>
                    <option value="list">List</option>
                    <option value="featured">Featured</option>
                  </select>
                </div>
                <div className="w-24">
                  <Input
                    variant="bordered"
                    size="sm"
                    label="Max Items"
                    type="number"
                    min={1}
                    max={50}
                    value={String(section.productLimit || "")}
                    onChange={(e) =>
                      update({
                        productLimit: e.target.value
                          ? parseInt(e.target.value)
                          : undefined,
                      })
                    }
                  />
                </div>
              </div>
            </>
          )}

          {/* Image section */}
          {section.type === "image" && (
            <>
              <div>
                <label className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400">
                  Image
                </label>
                {section.image && (
                  <img
                    src={section.image}
                    alt=""
                    className="mb-2 h-24 w-full rounded object-cover"
                  />
                )}
                <FileUploaderButton
                  className="text-light-text dark:border-dark-fg dark:text-dark-text rounded border border-black px-3 py-1.5 text-xs font-bold"
                  imgCallbackOnUpload={(url) => update({ image: url })}
                >
                  {section.image ? "Change Image" : "Upload Image"}
                </FileUploaderButton>
                {section.image && (
                  <button
                    type="button"
                    onClick={() => update({ image: undefined })}
                    className="ml-2 text-xs text-red-500"
                  >
                    Remove
                  </button>
                )}
              </div>
              <Input
                variant="bordered"
                size="sm"
                label="Caption (optional)"
                value={section.caption || ""}
                onChange={(e) => update({ caption: e.target.value })}
              />
              <label className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                <input
                  type="checkbox"
                  checked={!!section.fullWidth}
                  onChange={(e) => update({ fullWidth: e.target.checked })}
                />
                Full Width
              </label>
            </>
          )}

          {/* Contact section */}
          {section.type === "contact" && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <Input
                variant="bordered"
                size="sm"
                label="Email"
                type="email"
                value={section.email || ""}
                onChange={(e) => update({ email: e.target.value })}
              />
              <Input
                variant="bordered"
                size="sm"
                label="Phone"
                value={section.phone || ""}
                onChange={(e) => update({ phone: e.target.value })}
              />
              <Input
                variant="bordered"
                size="sm"
                label="Address"
                value={section.address || ""}
                onChange={(e) => update({ address: e.target.value })}
              />
            </div>
          )}

          {/* FAQ section */}
          {section.type === "faq" && (
            <div className="space-y-2">
              {(section.items || []).map((item, i) => (
                <div
                  key={i}
                  className="bg-light-bg dark:border-dark-fg dark:bg-dark-bg rounded border border-gray-200 p-2"
                >
                  <div className="flex items-start gap-2">
                    <div className="flex-1 space-y-1">
                      <Input
                        variant="bordered"
                        size="sm"
                        label="Question"
                        value={item.question}
                        onChange={(e) => {
                          const items = [...(section.items || [])];
                          items[i] = { ...items[i]!, question: e.target.value };
                          update({ items });
                        }}
                      />
                      <Textarea
                        variant="bordered"
                        size="sm"
                        label="Answer"
                        minRows={2}
                        value={item.answer}
                        onChange={(e) => {
                          const items = [...(section.items || [])];
                          items[i] = { ...items[i]!, answer: e.target.value };
                          update({ items });
                        }}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const items = (section.items || []).filter(
                          (_, j) => j !== i
                        );
                        update({ items });
                      }}
                      className="mt-1 text-xs text-red-500"
                    >
                      ✕
                    </button>
                  </div>
                </div>
              ))}
              <button
                type="button"
                onClick={() =>
                  update({
                    items: [
                      ...(section.items || []),
                      { question: "", answer: "" },
                    ],
                  })
                }
                className="text-xs font-bold text-blue-600 hover:underline dark:text-blue-400"
              >
                + Add FAQ Item
              </button>
            </div>
          )}

          {/* Testimonials section */}
          {section.type === "testimonials" && (
            <div className="space-y-2">
              {(section.testimonials || []).map((t, i) => (
                <div
                  key={i}
                  className="bg-light-bg dark:border-dark-fg dark:bg-dark-bg rounded border border-gray-200 p-2"
                >
                  <div className="flex items-start gap-2">
                    <div className="flex-1 space-y-1">
                      <Textarea
                        variant="bordered"
                        size="sm"
                        label="Quote"
                        minRows={2}
                        value={t.quote}
                        onChange={(e) => {
                          const ts = [...(section.testimonials || [])];
                          ts[i] = { ...ts[i]!, quote: e.target.value };
                          update({ testimonials: ts });
                        }}
                      />
                      <Input
                        variant="bordered"
                        size="sm"
                        label="Author"
                        value={t.author}
                        onChange={(e) => {
                          const ts = [...(section.testimonials || [])];
                          ts[i] = { ...ts[i]!, author: e.target.value };
                          update({ testimonials: ts });
                        }}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const ts = (section.testimonials || []).filter(
                          (_, j) => j !== i
                        );
                        update({ testimonials: ts });
                      }}
                      className="mt-1 text-xs text-red-500"
                    >
                      ✕
                    </button>
                  </div>
                </div>
              ))}
              <button
                type="button"
                onClick={() =>
                  update({
                    testimonials: [
                      ...(section.testimonials || []),
                      { quote: "", author: "" },
                    ],
                  })
                }
                className="text-xs font-bold text-blue-600 hover:underline dark:text-blue-400"
              >
                + Add Testimonial
              </button>
            </div>
          )}

          {/* Ingredients section */}
          {section.type === "ingredients" && (
            <div className="space-y-2">
              {(section.ingredientItems || []).map((item, i) => (
                <div
                  key={i}
                  className="bg-light-bg dark:border-dark-fg dark:bg-dark-bg flex items-center gap-2 rounded border border-gray-200 p-2"
                >
                  <div className="flex-1 space-y-1">
                    <Input
                      variant="bordered"
                      size="sm"
                      label="Name"
                      value={item.name}
                      onChange={(e) => {
                        const items = [...(section.ingredientItems || [])];
                        items[i] = { ...items[i]!, name: e.target.value };
                        update({ ingredientItems: items });
                      }}
                    />
                    <Input
                      variant="bordered"
                      size="sm"
                      label="Description (optional)"
                      value={item.description || ""}
                      onChange={(e) => {
                        const items = [...(section.ingredientItems || [])];
                        items[i] = {
                          ...items[i]!,
                          description: e.target.value,
                        };
                        update({ ingredientItems: items });
                      }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const items = (section.ingredientItems || []).filter(
                        (_, j) => j !== i
                      );
                      update({ ingredientItems: items });
                    }}
                    className="text-xs text-red-500"
                  >
                    ✕
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() =>
                  update({
                    ingredientItems: [
                      ...(section.ingredientItems || []),
                      { name: "" },
                    ],
                  })
                }
                className="text-xs font-bold text-blue-600 hover:underline dark:text-blue-400"
              >
                + Add Ingredient
              </button>
            </div>
          )}

          {/* Comparison section */}
          {section.type === "comparison" && (
            <div className="space-y-4">
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-gray-600 dark:text-gray-300">
                  Features (Rows)
                </label>
                {(section.comparisonFeatures || []).map((feature, fi) => (
                  <div key={fi} className="flex items-center gap-2">
                    <Input
                      variant="bordered"
                      size="sm"
                      label={`Feature ${fi + 1}`}
                      value={feature}
                      onChange={(e) => {
                        const features = [
                          ...(section.comparisonFeatures || []),
                        ];
                        features[fi] = e.target.value;
                        update({ comparisonFeatures: features });
                      }}
                    />
                    <button
                      type="button"
                      aria-label={`Remove feature ${fi + 1}`}
                      onClick={() => {
                        const features = (
                          section.comparisonFeatures || []
                        ).filter((_, j) => j !== fi);
                        const columns = (section.comparisonColumns || []).map(
                          (col) => ({
                            ...col,
                            values: col.values.filter((_, j) => j !== fi),
                          })
                        );
                        update({
                          comparisonFeatures: features,
                          comparisonColumns: columns,
                        });
                      }}
                      className="text-xs text-red-500"
                    >
                      ✕
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    const features = [
                      ...(section.comparisonFeatures || []),
                      "",
                    ];
                    const columns = (section.comparisonColumns || []).map(
                      (col) => ({
                        ...col,
                        values: [...col.values, ""],
                      })
                    );
                    update({
                      comparisonFeatures: features,
                      comparisonColumns: columns,
                    });
                  }}
                  className="text-xs font-bold text-blue-600 hover:underline dark:text-blue-400"
                >
                  + Add Feature
                </button>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-semibold text-gray-600 dark:text-gray-300">
                  Columns
                </label>
                {(section.comparisonColumns || []).map((col, ci) => (
                  <div
                    key={ci}
                    className="bg-light-bg dark:border-dark-fg dark:bg-dark-bg space-y-2 rounded border border-gray-200 p-2"
                  >
                    <div className="flex items-center gap-2">
                      <Input
                        variant="bordered"
                        size="sm"
                        label={`Column ${ci + 1} Heading`}
                        value={col.heading}
                        onChange={(e) => {
                          const columns = [
                            ...(section.comparisonColumns || []),
                          ];
                          columns[ci] = {
                            ...columns[ci]!,
                            heading: e.target.value,
                          };
                          update({ comparisonColumns: columns });
                        }}
                      />
                      <button
                        type="button"
                        aria-label={`Remove column ${ci + 1}`}
                        onClick={() => {
                          const columns = (
                            section.comparisonColumns || []
                          ).filter((_, j) => j !== ci);
                          update({ comparisonColumns: columns });
                        }}
                        className="text-xs text-red-500"
                      >
                        ✕
                      </button>
                    </div>
                    {(section.comparisonFeatures || []).map((feature, fi) => (
                      <Input
                        key={fi}
                        variant="bordered"
                        size="sm"
                        label={feature || `Feature ${fi + 1}`}
                        placeholder="e.g. Yes, Included, —"
                        value={col.values[fi] || ""}
                        onChange={(e) => {
                          const columns = [
                            ...(section.comparisonColumns || []),
                          ];
                          const nextValues = (
                            section.comparisonFeatures || []
                          ).map((_, idx) => col.values[idx] || "");
                          nextValues[fi] = e.target.value;
                          columns[ci] = { ...col, values: nextValues };
                          update({ comparisonColumns: columns });
                        }}
                      />
                    ))}
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    const features = section.comparisonFeatures || [];
                    update({
                      comparisonColumns: [
                        ...(section.comparisonColumns || []),
                        { heading: "", values: features.map(() => "") },
                      ],
                    });
                  }}
                  className="text-xs font-bold text-blue-600 hover:underline dark:text-blue-400"
                >
                  + Add Column
                </button>
              </div>
            </div>
          )}

          {/* Reviews section */}
          {section.type === "reviews" && (
            <p className="text-xs text-gray-500 dark:text-gray-400">
              This section automatically displays your customer reviews from
              Nostr.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
