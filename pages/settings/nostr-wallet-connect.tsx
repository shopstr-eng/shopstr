import { useCallback, useContext, useEffect, useRef, useState } from "react";
import {
  Input,
  Button,
  Card,
  CardBody,
  CardHeader,
  Spinner,
} from "@heroui/react";
import { SettingsBreadCrumbs } from "@/components/settings/settings-bread-crumbs";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import {
  CheckCircleIcon,
  ExclamationCircleIcon,
  WalletIcon,
} from "@heroicons/react/24/outline";
import { NostrWebLNProvider } from "@getalby/sdk";
import { formatWithCommas } from "@/components/utility-components/display-monetary-info";
import ProtectedRoute from "@/components/utility-components/protected-route";
import { NWCContext } from "@/components/utility-components/nostr-context-provider";

interface NwcWalletInfo {
  alias?: string;
  node?: { alias?: string };
  methods?: Array<string | undefined>;
}

const supportsGetBalance = (info: NwcWalletInfo | null | undefined) => {
  const methods = Array.isArray(info?.methods) ? info.methods : [];
  return methods.includes("getBalance") || methods.includes("get_balance");
};

const getWalletAlias = (info: NwcWalletInfo | null | undefined) =>
  info?.alias || info?.node?.alias || "Unknown";

const getSupportedMethodsText = (info: NwcWalletInfo | null | undefined) => {
  const methods = Array.isArray(info?.methods)
    ? info.methods.filter(
        (method: unknown): method is string =>
          typeof method === "string" && method.trim().length > 0
      )
    : [];
  return methods.length > 0 ? methods.join(", ") : "None";
};

const NWCSettingsPage = () => {
  const {
    nwcString: unlockedNWCString,
    legacyNWCString,
    nwcInfo: storedNWCInfo,
    hasStoredConnection,
    hasLegacyConnection,
    isUnlocked,
    saveConnection,
    ensureUnlocked,
    lockConnection,
    removeConnection,
  } = useContext(NWCContext);
  const [nwcString, setNwcString] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [walletInfo, setWalletInfo] = useState<NwcWalletInfo | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const [isBalanceLoading, setIsBalanceLoading] = useState(false);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSaved, setIsSaved] = useState(false);
  const balanceRequestIdRef = useRef(0);

  const fetchBalance = useCallback(async (connectionString: string | null) => {
    if (!connectionString) return;
    const requestId = ++balanceRequestIdRef.current;
    setIsBalanceLoading(true);
    setBalanceError(null);
    let nwc: NostrWebLNProvider | null = null;
    try {
      nwc = new NostrWebLNProvider({
        nostrWalletConnectUrl: connectionString,
      });
      await nwc.enable();
      const balanceRes = await nwc.getBalance();
      if (requestId !== balanceRequestIdRef.current) return;
      setBalance(balanceRes.balance / 1000); // Convert msats to sats
    } catch (e) {
      console.error("Failed to fetch balance", e);
      if (requestId !== balanceRequestIdRef.current) return;
      setBalance(null); // Clear balance on error
      setBalanceError("Unable to fetch balance.");
    } finally {
      nwc?.close();
      if (requestId === balanceRequestIdRef.current) {
        setIsBalanceLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    setWalletInfo(storedNWCInfo || null);
    if (unlockedNWCString) {
      setNwcString(unlockedNWCString);
      if (supportsGetBalance(storedNWCInfo)) {
        void fetchBalance(unlockedNWCString);
      } else {
        balanceRequestIdRef.current += 1;
        setBalance(null);
        setIsBalanceLoading(false);
        setBalanceError(null);
      }
    } else if (hasLegacyConnection && legacyNWCString) {
      balanceRequestIdRef.current += 1;
      setNwcString(legacyNWCString);
      setBalance(null);
      setIsBalanceLoading(false);
      setBalanceError(null);
    } else {
      balanceRequestIdRef.current += 1;
      setNwcString("");
      setBalance(null);
      setIsBalanceLoading(false);
      setBalanceError(null);
    }
  }, [
    fetchBalance,
    hasLegacyConnection,
    hasStoredConnection,
    legacyNWCString,
    storedNWCInfo,
    unlockedNWCString,
  ]);

  const handleSave = async () => {
    let nwc: NostrWebLNProvider | null = null;
    balanceRequestIdRef.current += 1;
    setIsLoading(true);
    setError(null);
    setIsSaved(false);
    setWalletInfo(null);
    setBalance(null);
    setIsBalanceLoading(false);
    setBalanceError(null);

    try {
      if (!nwcString || !nwcString.startsWith("nostr+walletconnect://")) {
        throw new Error(
          "Invalid Nostr Wallet Connect string. It must start with 'nostr+walletconnect://'"
        );
      }
      if (!passphrase || passphrase.trim() === "") {
        throw new Error("A passphrase is required to save this wallet.");
      }

      const url = new URL(nwcString);
      const secret = url.searchParams.get("secret");
      const relay = url.searchParams.get("relay");

      if (!secret || secret.length !== 64) {
        throw new Error(
          "Invalid or missing 'secret' parameter (must be 64 hex chars)."
        );
      }
      if (!relay) {
        throw new Error("Missing 'relay' parameter in the connection string.");
      }

      nwc = new NostrWebLNProvider({ nostrWalletConnectUrl: nwcString });
      await nwc.enable();
      const info = await nwc.getInfo();

      await saveConnection?.(nwcString, info, passphrase.trim());
      setWalletInfo(info);
      setIsSaved(true);
      setPassphrase("");

      if (supportsGetBalance(info)) {
        await fetchBalance(nwcString);
      }
    } catch (e: any) {
      console.error("Failed to validate or connect NWC wallet:", e);
      setError(
        `Failed to connect: ${
          e.message ||
          "Please check the connection string and wallet permissions."
        }`
      );
    } finally {
      setIsLoading(false);
      if (nwc) {
        nwc.close();
      }
    }
  };

  const handleUnlock = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const connectionString = await ensureUnlocked?.();
      if (supportsGetBalance(walletInfo)) {
        await fetchBalance(connectionString || null);
      }
    } catch (e: any) {
      setError(e?.message || "Failed to unlock NWC connection.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleRemove = () => {
    balanceRequestIdRef.current += 1;
    setNwcString("");
    setPassphrase("");
    setWalletInfo(null);
    setBalance(null);
    setIsBalanceLoading(false);
    setBalanceError(null);
    setError(null);
    removeConnection?.();
  };

  const handleLock = () => {
    balanceRequestIdRef.current += 1;
    setBalance(null);
    setIsBalanceLoading(false);
    setBalanceError(null);
    setError(null);
    lockConnection?.();
  };

  return (
    <ProtectedRoute>
      <div className="bg-light-bg dark:bg-dark-bg flex min-h-screen flex-col pt-24 pb-6">
        <div className="mx-auto w-full px-4 lg:w-1/2 lg:pl-4">
          <SettingsBreadCrumbs />
          <div className="p-4">
            <h2 className="text-light-text dark:text-dark-text mb-4 text-xl font-bold">
              NWC Connection
            </h2>
            <p className="text-light-text dark:text-dark-text mb-4 text-sm">
              Connect your wallet using a Nostr Wallet Connect (NIP-47)
              connection string (e.g., from Alby, Mutiny, or Umbrel). This
              allows Shopstr to request payments directly from your wallet. The
              raw connection secret stays encrypted at rest and is only kept in
              memory after you unlock it for the active session.
            </p>

            {hasLegacyConnection && !hasStoredConnection && (
              <div className="mb-4 flex items-center rounded border border-yellow-400 bg-yellow-100 p-3 text-yellow-800">
                <ExclamationCircleIcon className="mr-2 h-5 w-5" />
                <span className="text-sm">
                  This wallet connection was saved before encrypted storage was
                  added. Add a passphrase and save it again to migrate it
                  securely.
                </span>
              </div>
            )}

            <Input
              isClearable
              type="password"
              name="nwc-connection-string"
              autoComplete="off"
              label="Nostr Wallet Connect String"
              placeholder="nostr+walletconnect://..."
              value={nwcString}
              onValueChange={setNwcString}
              className="mb-4"
              isDisabled={hasStoredConnection && !isUnlocked}
              classNames={{
                label: "text-light-text dark:text-dark-text",
                input: "text-light-text dark:text-dark-text",
              }}
            />

            <Input
              name="nwc-wallet-passphrase"
              autoComplete="new-password"
              label="Wallet Passphrase"
              placeholder="Enter a passphrase to encrypt this connection"
              value={passphrase}
              onValueChange={setPassphrase}
              type="password"
              className="mb-4"
              isDisabled={hasStoredConnection && !isUnlocked}
              classNames={{
                label: "text-light-text dark:text-dark-text",
                input: "text-light-text dark:text-dark-text",
              }}
            />

            {error && (
              <div className="mb-4 flex items-center rounded border border-red-400 bg-red-100 p-3 text-red-700">
                <ExclamationCircleIcon className="mr-2 h-5 w-5" />
                <span className="text-sm">{error}</span>
              </div>
            )}

            {isSaved && !error && (
              <div className="mb-4 flex items-center rounded border border-green-400 bg-green-100 p-3 text-green-700">
                <CheckCircleIcon className="mr-2 h-5 w-5" />
                <span className="text-sm">Wallet connected successfully!</span>
              </div>
            )}

            <div className="flex items-center">
              {hasStoredConnection && !isUnlocked ? (
                <Button
                  className={SHOPSTRBUTTONCLASSNAMES}
                  onClick={handleUnlock}
                  isLoading={isLoading}
                >
                  {isLoading ? "Unlocking..." : "Unlock Wallet"}
                </Button>
              ) : (
                <Button
                  className={SHOPSTRBUTTONCLASSNAMES}
                  onClick={handleSave}
                  isLoading={isLoading}
                >
                  {isLoading
                    ? hasLegacyConnection && !hasStoredConnection
                      ? "Migrating..."
                      : "Connecting..."
                    : isSaved
                      ? "Saved!"
                      : hasLegacyConnection && !hasStoredConnection
                        ? "Migrate Connection"
                        : "Save Connection"}
                </Button>
              )}

              {walletInfo && (
                <Button
                  color="danger"
                  variant="light"
                  className="ml-4"
                  onClick={handleRemove}
                >
                  Disconnect Wallet
                </Button>
              )}

              {walletInfo && isUnlocked && (
                <Button variant="light" className="ml-4" onClick={handleLock}>
                  Lock Wallet
                </Button>
              )}
            </div>

            {walletInfo && (
              <Card className="bg-light-fg dark:bg-dark-fg mt-6">
                <CardHeader>
                  <WalletIcon className="text-light-text dark:text-dark-text mr-2 h-5 w-5" />
                  <h3 className="text-light-text dark:text-dark-text font-bold">
                    Connected Wallet: {getWalletAlias(walletInfo)}
                  </h3>
                </CardHeader>
                <CardBody>
                  {!supportsGetBalance(walletInfo) ? (
                    <p className="text-sm text-gray-500">
                      Balance: Not available
                    </p>
                  ) : hasStoredConnection && !isUnlocked ? (
                    <p className="text-sm text-gray-500">
                      Balance: Unlock wallet to view
                    </p>
                  ) : isBalanceLoading ? (
                    <div className="flex items-center gap-2">
                      <Spinner size="sm" />
                      <span className="text-sm text-gray-500">
                        Fetching balance...
                      </span>
                    </div>
                  ) : balance !== null ? (
                    <p className="text-light-text dark:text-dark-text">
                      Balance: {formatWithCommas(balance, "sats")}
                    </p>
                  ) : balanceError ? (
                    <p className="text-sm text-red-500">{balanceError}</p>
                  ) : (
                    <p className="text-sm text-gray-500">
                      Balance: Not available
                    </p>
                  )}
                  <p className="mt-2 text-sm text-gray-500">
                    Supports: {getSupportedMethodsText(walletInfo)}
                  </p>
                </CardBody>
              </Card>
            )}
          </div>
        </div>
      </div>
    </ProtectedRoute>
  );
};

export default NWCSettingsPage;
