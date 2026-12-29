import React from "react";
import { Card, CardHeader, CardBody, Image, Button } from "@heroui/react";
import { Community } from "@/utils/types/types";
import { useRouter } from "next/router";
import { nip19 } from "nostr-tools";
import { getSafeCommunityImageUrl } from "@/utils/communities/community-helpers";

interface CommunityCardProps {
  community: Community;
}

const CommunityCard: React.FC<CommunityCardProps> = ({ community }) => {
  const router = useRouter();
  const safeImageUrl = getSafeCommunityImageUrl(community.image);
  const moderatorCount = community.moderators?.length ?? 0;

  const handleVisit = () => {
    const naddr = nip19.naddrEncode({
      identifier: community.d,
      pubkey: community.pubkey,
      kind: 34550,
    });
    router.push(`/communities/${naddr}`);
  };

  return (
    <Card className="h-full w-full py-4">
      <CardHeader className="flex-col items-start px-4 pt-2 pb-0">
        <div className="flex w-full items-center justify-between gap-2">
          <p className="text-tiny font-bold uppercase">Community</p>
          <span className="text-tiny text-default-500">
            {moderatorCount} {moderatorCount === 1 ? "moderator" : "moderators"}
          </span>
        </div>
        <h4 className="text-large line-clamp-2 h-14 font-bold">
          {community.name}
        </h4>
      </CardHeader>
      <CardBody className="flex flex-1 flex-col justify-between overflow-visible py-2">
        <div>
          {safeImageUrl ? (
            <Image
              alt={community.name}
              className="h-[140px] w-full rounded-xl object-cover"
              src={safeImageUrl}
              width={270}
            />
          ) : (
            <div
              aria-label={`${community.name} fallback banner`}
              className="bg-default-100 text-default-500 flex h-[140px] w-full items-center justify-center rounded-xl text-2xl font-bold uppercase"
            >
              {community.name.trim().slice(0, 2) || "CM"}
            </div>
          )}
          <p className="text-default-500 mt-2 line-clamp-3 text-sm">
            {community.description}
          </p>
        </div>
        <Button onClick={handleVisit} className="mt-4 w-full">
          Visit
        </Button>
      </CardBody>
    </Card>
  );
};

export default CommunityCard;
