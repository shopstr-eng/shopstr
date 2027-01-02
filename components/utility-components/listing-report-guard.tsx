import { useState, type ReactNode } from "react";
import { Button, Chip } from "@heroui/react";
import {
  getReportModerationLabel,
  type ReportModerationSignal,
} from "@/utils/nostr/report-moderation";

export function ListingReportChip({
  signal,
}: {
  signal: ReportModerationSignal;
}) {
  if (signal.level === "none") return null;

  return (
    <Chip
      color={signal.level === "trusted_warning" ? "warning" : "danger"}
      size="sm"
      variant="flat"
    >
      {getReportModerationLabel(signal, "listing")}
    </Chip>
  );
}

export default function ListingReportGuard({
  reportSignal,
  children,
}: {
  reportSignal: ReportModerationSignal;
  children: ReactNode;
}) {
  const [hasRevealedReportedContent, setHasRevealedReportedContent] =
    useState(false);
  const shouldBlurReportedContent =
    reportSignal.level === "reported_by_you" ||
    reportSignal.level === "trusted_blur";
  const isReportContentBlurred =
    shouldBlurReportedContent && !hasRevealedReportedContent;
  const reportDescription =
    reportSignal.level === "reported_by_you"
      ? "You flagged this listing."
      : "Reported by trusted marketplace contacts.";
  const revealReportedContent = () => setHasRevealedReportedContent(true);

  return (
    <div className="relative w-full overflow-hidden rounded-2xl">
      <div
        aria-hidden={isReportContentBlurred}
        inert={isReportContentBlurred}
        className={isReportContentBlurred ? "blur-sm" : ""}
      >
        {children}
      </div>
      {isReportContentBlurred && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-black/55 p-4 text-center text-white">
          <div>
            <div className="bg-background mb-2 inline-flex rounded-full">
              <ListingReportChip signal={reportSignal} />
            </div>
            <p className="text-sm opacity-90">{reportDescription}</p>
          </div>
          <Button size="sm" variant="flat" onPress={revealReportedContent}>
            Show listing
          </Button>
        </div>
      )}
    </div>
  );
}
