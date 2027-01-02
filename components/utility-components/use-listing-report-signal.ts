import { useContext, useMemo } from "react";
import { FollowsContext, ReportsContext } from "@/utils/context/context";
import {
  getDirectFollowPubkeys,
  getListingReportSignal,
  summarizeReportEvents,
} from "@/utils/nostr/report-moderation";
import type { ProductData } from "@/utils/parsers/product-parser-functions";
import { SignerContext } from "./nostr-context-provider";

export default function useListingReportSignal() {
  const { pubkey: userPubkey } = useContext(SignerContext);
  const { followList, firstDegreeFollowsLength } = useContext(FollowsContext);
  const { reportEvents } = useContext(ReportsContext);
  const summaries = useMemo(
    () =>
      summarizeReportEvents({
        reportEvents,
        directFollowPubkeys: getDirectFollowPubkeys(
          followList,
          firstDegreeFollowsLength
        ),
        userPubkey,
      }),
    [reportEvents, followList, firstDegreeFollowsLength, userPubkey]
  );

  return (product: ProductData) => getListingReportSignal(product, summaries);
}
