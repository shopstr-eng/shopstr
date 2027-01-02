import { useState, useEffect, useContext, useMemo } from "react";
import { nip19 } from "nostr-tools";
import { useRouter } from "next/router";
import { Button, Input, useDisclosure } from "@heroui/react";
import { MagnifyingGlassIcon } from "@heroicons/react/24/outline";
import {
  ChatReadFilter,
  countUnreadConversations,
  filterConversations,
} from "@/utils/messages/chat-filter-helpers";
import { decryptNpub, generateKeys } from "@/utils/nostr/key-utilities";
import {
  constructGiftWrappedEvent,
  constructMessageSeal,
  constructMessageGiftWrap,
  sendGiftWrappedMessageEvent,
} from "@/utils/nostr/gift-wrap";
import { ChatsContext, ProfileMapContext } from "../../utils/context/context";
import ShopstrSpinner from "../utility-components/shopstr-spinner";
import ChatPanel from "./chat-panel";
import ChatButton from "./chat-button";
import { NostrMessageEvent, ChatObject } from "../../utils/types/types";
import { useKeyPress } from "@/utils/keypress-handler";
import FailureModal from "../utility-components/failure-modal";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import SignInModal from "../sign-in/SignInModal";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import { createNip98AuthorizationHeader } from "@/utils/nostr/nip98-auth";

const Messages = ({ isPayment }: { isPayment: boolean }) => {
  const router = useRouter();
  const { isOpen, onOpen, onClose } = useDisclosure();
  const chatsContext = useContext(ChatsContext);
  const arrowUpPressed = useKeyPress("ArrowUp");
  const arrowDownPressed = useKeyPress("ArrowDown");
  const escapePressed = useKeyPress("Escape");

  const [chatsMap, setChatsMap] = useState<Map<string, ChatObject>>(new Map()); // Map<chatPubkey, chat>
  const [sortedChatsByLastMessage, setSortedChatsByLastMessage] = useState<
    [string, ChatObject][]
  >([]); // [chatPubkey, chat]
  const profileMapContext = useContext(ProfileMapContext);
  const [currentChatPubkey, setCurrentChatPubkey] = useState("");
  const [chatSearch, setChatSearch] = useState("");
  const [unreadFilter, setUnreadFilter] = useState<ChatReadFilter>("all");

  const [isChatsLoading, setIsChatsLoading] = useState(true);
  const [isSendingDMLoading, setIsSendingDMLoading] = useState(false);
  const { signer, pubkey: userPubkey } = useContext(SignerContext);
  const { nostr } = useContext(NostrContext);

  const [isClient, setIsClient] = useState(false);

  const [showFailureModal, setShowFailureModal] = useState(false);
  const [failureText, setFailureText] = useState("");
  const [initialMessage, setInitialMessage] = useState("");

  const [randomNpubForSender, setRandomNpubForSender] = useState<string>("");
  const [randomNsecForSender, setRandomNsecForSender] = useState<string>("");
  const [randomNpubForReceiver, setRandomNpubForReceiver] =
    useState<string>("");
  const [randomNsecForReceiver, setRandomNsecForReceiver] =
    useState<string>("");

  useEffect(() => {
    const fetchKeys = async () => {
      const { nsec: nsecForSender, npub: npubForSender } = await generateKeys();
      setRandomNpubForSender(npubForSender);
      setRandomNsecForSender(nsecForSender);
      const { nsec: nsecForReceiver, npub: npubForReceiver } =
        await generateKeys();
      setRandomNpubForReceiver(npubForReceiver);
      setRandomNsecForReceiver(nsecForReceiver);
    };

    fetchKeys();
  }, []);

  useEffect(() => {
    setIsClient(true);
  }, []);

  useEffect(() => {
    async function loadChats() {
      if (!chatsContext) {
        setIsChatsLoading(false);
        return;
      }
      if (!chatsContext.isLoading && chatsContext.chatsMap) {
        // comes here only if signInMethod is extension or its nsec and passphrase is valid
        const decryptedChats = await getDecryptedChatsFromContext();
        const passedNPubkey = router.query.pk ? router.query.pk : null;
        if (passedNPubkey) {
          const pubkey = decryptNpub(passedNPubkey as string);
          if (pubkey) {
            if (!decryptedChats.has(pubkey)) {
              decryptedChats.set(pubkey, {
                unreadCount: 0,
                decryptedChat: [],
              });
            }
            enterChat(pubkey);
            const productTitle = router.query.productTitle as
              string | undefined;
            const productUrl = router.query.productUrl as string | undefined;
            if (productTitle) {
              const draftText = productUrl
                ? `Re: "${productTitle}" — ${productUrl}\n\n`
                : `Re: "${productTitle}"\n\n`;
              setInitialMessage(draftText);
            }
          }
        }
        setChatsMap(decryptedChats);
        if (currentChatPubkey) {
          // if the current chat is already open, mark all messages as read
          markAllMessagesAsReadInChatRoom(currentChatPubkey);
        }
        setIsChatsLoading(chatsContext.isLoading);
        return;
      }
    }
    loadChats();
  }, [chatsContext, isPayment]);

  useEffect(() => {
    const sortedChatsByLastMessage = Array.from(chatsMap.entries()).sort(
      (a: [string, ChatObject], b: [string, ChatObject]) => {
        if (a[1].decryptedChat.length === 0) return -1;
        const aLastMessage =
          a[1].decryptedChat.length > 0
            ? a[1].decryptedChat[a[1].decryptedChat.length - 1]!.created_at
            : 0;
        const bLastMessage =
          b[1].decryptedChat.length > 0
            ? b[1].decryptedChat[b[1].decryptedChat.length - 1]!.created_at
            : 0;
        return bLastMessage - aLastMessage;
      }
    );
    setSortedChatsByLastMessage(sortedChatsByLastMessage);
  }, [chatsMap]);

  const unreadConversationsCount = useMemo(
    () => countUnreadConversations(sortedChatsByLastMessage),
    [sortedChatsByLastMessage]
  );

  const visibleChats = useMemo(
    () =>
      filterConversations(sortedChatsByLastMessage, {
        query: chatSearch,
        unreadOnly: unreadFilter === "unread",
        profileData: profileMapContext?.profileData,
      }),
    [
      sortedChatsByLastMessage,
      chatSearch,
      unreadFilter,
      profileMapContext?.profileData,
    ]
  );

  // useEffect used to traverse visible chats via arrow keys
  useEffect(() => {
    if (chatsMap.size === 0 || isChatsLoading) return;
    if ((arrowUpPressed || arrowDownPressed) && visibleChats.length > 0) {
      if (currentChatPubkey === "") {
        enterChat(visibleChats[0]![0]);
      } else {
        const index = visibleChats.findIndex(
          ([pubkey]) => pubkey === currentChatPubkey
        );
        if (arrowUpPressed) {
          if (index > 0) enterChat(visibleChats[index - 1]![0]);
        } else if (arrowDownPressed) {
          if (index === -1) {
            enterChat(visibleChats[0]![0]);
          } else if (index < visibleChats.length - 1) {
            enterChat(visibleChats[index + 1]![0]);
          }
        }
      }
    }
    if (escapePressed) {
      goBackFromChatRoom();
    }
  }, [arrowUpPressed, arrowDownPressed, escapePressed, visibleChats]);

  const getDecryptedChatsFromContext: () => Promise<
    Map<string, ChatObject>
  > = async () => {
    const decryptedChats: Map<string, ChatObject> = new Map(); //  entry: [chatPubkey, chat]
    for (const entry of chatsContext.chatsMap) {
      const chatPubkey = entry[0] as string;
      const chat = entry[1] as NostrMessageEvent[];
      const decryptedChat: NostrMessageEvent[] = [];
      let unreadCount = 0;

      for (const messageEvent of chat) {
        let plainText;
        let tagsMap: Map<string, string> = new Map();
        if (messageEvent.kind === 14) {
          plainText = messageEvent.content;
          tagsMap = new Map(
            messageEvent.tags
              .filter((tag): tag is [string, string] => tag.length === 2)
              .map(([k, v]) => [k, v])
          );
        }
        const subject = tagsMap.get("subject") ? tagsMap.get("subject") : null;
        if (
          (isPayment &&
            subject &&
            (subject === "order-payment" ||
              subject === "order-info" ||
              subject === "payment-change" ||
              subject === "order-receipt" ||
              subject === "shipping-info" ||
              subject === "address-change" ||
              subject === "zapsnag-order")) ||
          (!isPayment && subject && subject === "listing-inquiry")
        ) {
          if (plainText) {
            decryptedChat.push({ ...messageEvent, content: plainText });
            if (!messageEvent.read && messageEvent.pubkey !== userPubkey) {
              unreadCount += 1;
            }
          }
        }
      }
      if (decryptedChat.length > 0) {
        decryptedChats.set(chatPubkey, { unreadCount, decryptedChat });
      }
    }
    return decryptedChats;
  };

  const markAllMessagesAsReadInChatRoom = (pubkeyOfChat: string) => {
    setChatsMap((prevChatMap) => {
      const updatedChat = prevChatMap.get(pubkeyOfChat) as ChatObject;
      if (updatedChat) {
        updatedChat.unreadCount = 0;
        const encryptedChat = chatsContext.chatsMap.get(
          pubkeyOfChat
        ) as NostrMessageEvent[];
        if (!encryptedChat) return prevChatMap;
        const wrappedIdsToMark: string[] = [];
        encryptedChat.forEach((message) => {
          if (!message.read) {
            message.read = true;
            if (message.wrappedEventId) {
              wrappedIdsToMark.push(message.wrappedEventId);
            }
          }
        });
        if (wrappedIdsToMark.length > 0) {
          const body = JSON.stringify({ messageIds: wrappedIdsToMark });
          createNip98AuthorizationHeader(
            signer!,
            `${window.location.origin}/api/db/mark-messages-read`,
            "POST",
            body
          )
            .then((authHeader) =>
              fetch("/api/db/mark-messages-read", {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: authHeader,
                },
                body,
              })
            )
            .catch((err) =>
              console.error("Failed to mark messages as read:", err)
            );
        }
        const newChatMap = new Map(prevChatMap);
        newChatMap.set(pubkeyOfChat, updatedChat);
        return newChatMap;
      }
      return prevChatMap;
    });
  };

  const enterChat = (pubkeyOfChat: string) => {
    setCurrentChatPubkey(pubkeyOfChat as string);
    // mark all messages in chat as read
    markAllMessagesAsReadInChatRoom(pubkeyOfChat as string);
  };

  const goBackFromChatRoom = () => {
    // used when in chatroom on smaller devices
    setCurrentChatPubkey("");
  };

  const handleSendGiftWrappedMessage = async (message: string) => {
    setIsSendingDMLoading(true);
    try {
      const decodedRandomPubkeyForSender = nip19.decode(randomNpubForSender);
      const decodedRandomPrivkeyForSender = nip19.decode(randomNsecForSender);
      const decodedRandomPubkeyForReceiver = nip19.decode(
        randomNpubForReceiver
      );
      const decodedRandomPrivkeyForReceiver = nip19.decode(
        randomNsecForReceiver
      );
      const giftWrappedMessageEvent = await constructGiftWrappedEvent(
        userPubkey!,
        currentChatPubkey,
        message,
        "listing-inquiry"
      );
      const receiverSealedEvent = await constructMessageSeal(
        signer!,
        giftWrappedMessageEvent,
        userPubkey!,
        currentChatPubkey
      );
      const senderSealedEvent = await constructMessageSeal(
        signer!,
        giftWrappedMessageEvent,
        userPubkey!,
        userPubkey!
      );
      const senderGiftWrappedEvent = await constructMessageGiftWrap(
        senderSealedEvent,
        decodedRandomPubkeyForSender.data as string,
        decodedRandomPrivkeyForSender.data as Uint8Array,
        userPubkey!
      );
      const receiverGiftWrappedEvent = await constructMessageGiftWrap(
        receiverSealedEvent,
        decodedRandomPubkeyForReceiver.data as string,
        decodedRandomPrivkeyForReceiver.data as Uint8Array,
        currentChatPubkey
      );
      await sendGiftWrappedMessageEvent(nostr!, senderGiftWrappedEvent, signer);
      await sendGiftWrappedMessageEvent(
        nostr!,
        receiverGiftWrappedEvent,
        signer
      );
      chatsContext.addNewlyCreatedMessageEvent(
        {
          ...giftWrappedMessageEvent,
          sig: "",
          read: true,
        },
        true
      );

      setIsSendingDMLoading(false);
    } catch {
      setFailureText("Error sending inquiry.");
      setShowFailureModal(true);
      setIsSendingDMLoading(false);
    }
  };

  // Function to handle page reload
  const handleReload = () => {
    window.location.reload();
  };

  return (
    <div className="bg-light-bg dark:bg-dark-bg min-h-screen text-gray-800 dark:text-gray-200">
      <div className="container mx-auto px-4 py-10">
        {chatsMap.size === 0 ? (
          <div className="flex h-[66vh] items-center justify-center">
            {isChatsLoading ? (
              <div className="flex items-center justify-center">
                <ShopstrSpinner />
              </div>
            ) : (
              <div className="mx-auto w-full max-w-lg rounded-xl bg-white p-10 shadow-xl transition-all dark:bg-gray-800">
                <div className="text-center">
                  {isClient && userPubkey ? (
                    <div className="space-y-6">
                      <h2 className="text-3xl font-semibold text-gray-700 dark:text-gray-100">
                        No messages... yet!
                      </h2>
                      <div className="mt-2 text-base text-gray-600 dark:text-gray-300">
                        <p>Just logged in?</p>
                        <p className="mt-1 font-medium">
                          Try reloading the page.
                        </p>
                      </div>
                      <div className="pt-4">
                        <Button
                          onClick={handleReload}
                          className={`${SHOPSTRBUTTONCLASSNAMES} mt-6`}
                        >
                          Reload
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <h2 className="text-2xl font-bold text-gray-700 dark:text-gray-100">
                        You must be signed in to see your chats!
                      </h2>
                      <div className="pt-4">
                        <Button
                          onClick={onOpen}
                          className={`${SHOPSTRBUTTONCLASSNAMES} mt-6`}
                        >
                          Sign In
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-row">
            <div className="dark:bg-dark-bg h-[85vh] w-full overflow-y-auto rounded-md pb-12 md:w-[450px] md:max-w-[33%] md:flex-shrink-0 md:pb-0 lg:pb-0">
              <div className="mx-3 mb-3 flex flex-col gap-2">
                <Input
                  aria-label="Search conversations"
                  className="text-light-text dark:text-dark-text"
                  isClearable
                  placeholder="Search name, npub, or message..."
                  size="sm"
                  startContent={
                    <MagnifyingGlassIcon
                      aria-hidden="true"
                      className="h-4 w-4 text-gray-400"
                    />
                  }
                  value={chatSearch}
                  onChange={(e) => setChatSearch(e.target.value)}
                  onClear={() => setChatSearch("")}
                />
                <div
                  className="flex flex-wrap items-center gap-2"
                  role="group"
                  aria-label="Filter conversations"
                >
                  {(
                    [
                      {
                        key: "all" as const,
                        label: `All (${sortedChatsByLastMessage.length})`,
                      },
                      {
                        key: "unread" as const,
                        label: `Unread (${unreadConversationsCount})`,
                      },
                    ] as const
                  ).map(({ key, label }) => {
                    const isActive = unreadFilter === key;
                    return (
                      <Button
                        key={key}
                        aria-pressed={isActive}
                        size="sm"
                        className={
                          isActive
                            ? SHOPSTRBUTTONCLASSNAMES
                            : "bg-light-fg dark:bg-dark-fg text-light-text dark:text-dark-text"
                        }
                        onClick={() => setUnreadFilter(key)}
                      >
                        {label}
                      </Button>
                    );
                  })}
                </div>
              </div>
              {visibleChats.length === 0 ? (
                <div className="border-light-fg dark:border-dark-fg mx-3 rounded-md border-2 px-4 py-6 text-center">
                  <p className="text-light-text dark:text-dark-text text-sm font-medium">
                    No conversations match your filter.
                  </p>
                  <Button
                    size="sm"
                    className={`${SHOPSTRBUTTONCLASSNAMES} mt-3`}
                    onClick={() => {
                      setChatSearch("");
                      setUnreadFilter("all");
                    }}
                  >
                    Clear
                  </Button>
                </div>
              ) : (
                visibleChats.map(
                  ([pubkeyOfChat, chatObject]: [string, ChatObject]) => {
                    return (
                      <ChatButton
                        key={pubkeyOfChat}
                        pubkeyOfChat={pubkeyOfChat}
                        chatObject={chatObject}
                        openedChatPubkey={currentChatPubkey}
                        handleClickChat={enterChat}
                      />
                    );
                  }
                )
              )}
            </div>
            <ChatPanel
              handleGoBack={goBackFromChatRoom}
              chatsMap={chatsMap}
              currentChatPubkey={currentChatPubkey}
              isSendingDMLoading={isSendingDMLoading}
              handleSendMessage={handleSendGiftWrappedMessage}
              isPayment={isPayment}
              initialMessage={initialMessage}
            />
          </div>
        )}
      </div>
      <SignInModal isOpen={isOpen} onClose={onClose} />
      <FailureModal
        bodyText={failureText}
        isOpen={showFailureModal}
        onClose={() => {
          setShowFailureModal(false);
          setFailureText("");
        }}
      />
    </div>
  );
};

export default Messages;
