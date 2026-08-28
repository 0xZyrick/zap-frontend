import { useConnect, useAccount, useProvider, useDisconnect } from "@starknet-react/core";
import { USE_CARTRIDGE } from "../lib/dojoConfig";
import { devAccount, devProvider } from "../lib/starknetDev";

export function useWallet() {
  const { connectAsync, connectors, isPending } = useConnect();
  const { account: starknetAccount, address, isConnected } = useAccount();
  const { provider: starknetProvider } = useProvider();
  const { disconnect: disconnectStarknet } = useDisconnect();
  const cartridgeConnector = connectors.find((connector) => {
    const id = `${connector.id || ""} ${connector.name || ""}`.toLowerCase();
    return id.includes("controller") || id.includes("cartridge");
  });

  const connect_wallet = async () => {
    // Dev mode — return prefunded Katana account directly, no Controller needed
    if (!USE_CARTRIDGE) {
      return { account: devAccount, provider: devProvider, address: devAccount.address };
    }
    if (!cartridgeConnector) throw new Error("Cartridge Controller is unavailable.");
    if (isConnected && starknetAccount && starknetProvider) {
      return { account: starknetAccount, provider: starknetProvider, address };
    }
    await connectAsync({ connector: cartridgeConnector });
    let connectedAddress = null;
    try {
      const accounts = await cartridgeConnector.request?.({
        type: "wallet_requestAccounts",
        params: { silent_mode: true },
      });
      connectedAddress = accounts?.[0] || null;
    } catch {}
    const account = await cartridgeConnector.account(starknetProvider);
    const provider = account?.provider || starknetProvider;
    const walletAddress = account?.address || connectedAddress || address;
    if (!account || !walletAddress) {
      throw new Error("Wallet connection did not return an address");
    }
    return {
      connected: true,
      account,
      provider,
      address: walletAddress,
    };
  };

  // In dev mode expose the dev account directly
  const activeAccount  = USE_CARTRIDGE ? starknetAccount  : devAccount;
  const activeProvider = USE_CARTRIDGE ? starknetProvider : devProvider;
  const activeAddress  = USE_CARTRIDGE ? address          : devAccount.address;

  return {
    account:    activeAccount,
    address:    activeAddress,
    provider:   activeProvider,
    loading:    isPending,
    error:      null,
    connect:    connect_wallet,
    isConnected: isConnected,
    disconnect: disconnectStarknet,
    hasCartridgeWallet: !!cartridgeConnector,
  };
}
