import { useContext, useState, useMemo } from "react";
import { useRouter } from "next/router";
import { CommunityContext } from "@/utils/context/context";
import CommunityCard from "@/components/communities/CommunityCard";
import {
  Spinner,
  Input,
  Divider,
  Select,
  SelectItem,
  Button,
} from "@heroui/react";
import { MagnifyingGlassIcon } from "@heroicons/react/24/outline";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import {
  CommunitySortOption,
  filterAndSortCommunities,
} from "@/utils/communities/community-helpers";

const CommunitiesDiscoveryPage = () => {
  const router = useRouter();
  const { communities, isLoading } = useContext(CommunityContext);
  const { pubkey } = useContext(SignerContext);
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState<CommunitySortOption>("newest");

  const { myCommunities, otherCommunities } = useMemo(() => {
    const all = Array.from(communities.values());
    const my = pubkey ? all.filter((c) => c.pubkey === pubkey) : [];
    const others = pubkey ? all.filter((c) => c.pubkey !== pubkey) : all;
    return { myCommunities: my, otherCommunities: others };
  }, [communities, pubkey]);

  const filteredMyCommunities = useMemo(
    () =>
      filterAndSortCommunities(myCommunities, {
        query: searchQuery,
        sortBy,
      }),
    [myCommunities, searchQuery, sortBy]
  );

  const filteredOtherCommunities = useMemo(
    () =>
      filterAndSortCommunities(otherCommunities, {
        query: searchQuery,
        sortBy,
      }),
    [otherCommunities, searchQuery, sortBy]
  );

  const totalVisibleCount =
    filteredMyCommunities.length + filteredOtherCommunities.length;
  const hasSearchQuery = searchQuery.trim().length > 0;

  return (
    <div className="bg-light-bg dark:bg-dark-bg flex min-h-screen flex-col pt-24 md:pb-20">
      <div className="container mx-auto max-w-7xl px-4">
        {isLoading && communities.size === 0 ? (
          <div className="flex justify-center pt-10">
            <Spinner label="Loading communities..." />
          </div>
        ) : (
          <>
            {/* --- Main Heading and Search / Sort Bar --- */}
            <h1 className="text-light-text dark:text-dark-text mb-4 text-center text-4xl font-bold">
              Discover Communities
            </h1>
            <div className="mx-auto mb-4 flex max-w-3xl flex-col items-center justify-center gap-3 sm:flex-row">
              <Input
                isClearable
                aria-label="Search"
                placeholder="Search communities..."
                value={searchQuery}
                onClear={() => setSearchQuery("")}
                onValueChange={setSearchQuery}
                className="w-full sm:flex-1"
                startContent={
                  <MagnifyingGlassIcon className="text-default-400 pointer-events-none h-5 w-5 flex-shrink-0" />
                }
              />
              <Select
                aria-label="Sort communities"
                className="w-full sm:w-48"
                selectedKeys={[sortBy]}
                onChange={(e) => {
                  if (e.target.value) {
                    setSortBy(e.target.value as CommunitySortOption);
                  }
                }}
              >
                <SelectItem key="newest">Newest</SelectItem>
                <SelectItem key="name">Name (A–Z)</SelectItem>
                <SelectItem key="moderators">Most Moderators</SelectItem>
              </Select>
              {pubkey && (
                <Button
                  className={SHOPSTRBUTTONCLASSNAMES}
                  onClick={() => router.push("/settings/community")}
                >
                  {myCommunities.length > 0
                    ? "Manage Community"
                    : "Create Community"}
                </Button>
              )}
            </div>

            {communities.size > 0 && (
              <p className="text-default-500 mb-6 text-center text-sm">
                Showing {totalVisibleCount}{" "}
                {totalVisibleCount === 1 ? "community" : "communities"}
                {hasSearchQuery ? ` of ${communities.size}` : ""}
              </p>
            )}

            {/* --- User's Pinned Communities (Conditional) --- */}
            {filteredMyCommunities.length > 0 && (
              <div className="mb-12">
                <h2 className="text-light-text dark:text-dark-text mb-4 text-2xl font-bold">
                  My Community 📌 ({filteredMyCommunities.length})
                </h2>
                <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {filteredMyCommunities.map((community) => (
                    <CommunityCard key={community.id} community={community} />
                  ))}
                </div>
                <Divider className="my-8" />
              </div>
            )}

            {/* --- Grid of Other Communities --- */}
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {filteredOtherCommunities.map((community) => (
                <CommunityCard key={community.id} community={community} />
              ))}
            </div>

            {/* --- Empty States --- */}
            {!isLoading && communities.size === 0 ? (
              <div className="text-light-text/80 dark:text-dark-text/80 mt-10 flex flex-col items-center gap-3 text-center">
                <p>No communities found yet.</p>
                {pubkey && (
                  <Button
                    className={SHOPSTRBUTTONCLASSNAMES}
                    onClick={() => router.push("/settings/community")}
                  >
                    Create Community
                  </Button>
                )}
              </div>
            ) : (
              !isLoading &&
              totalVisibleCount === 0 &&
              hasSearchQuery && (
                <div className="text-light-text/80 dark:text-dark-text/80 mt-10 flex flex-col items-center gap-3 text-center">
                  <p>No communities match your search.</p>
                  <Button variant="flat" onClick={() => setSearchQuery("")}>
                    Clear search
                  </Button>
                </div>
              )
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default CommunitiesDiscoveryPage;
