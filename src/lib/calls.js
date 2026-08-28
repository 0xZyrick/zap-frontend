// ─────────────────────────────────────────────────────────────────────────────
//  ZAP · Contract Calls
//  Every on-chain interaction lives here.
//  Each function accepts an `account` (starknet.js Account) + params,
//  executes the call, and returns the tx hash.
// ─────────────────────────────────────────────────────────────────────────────

import { hash, num, shortString } from "starknet";
import { CONTRACTS } from "./dojoConfig";

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Encode a plain string as felt252 (max 31 chars). */
export const toFelt = (str) => shortString.encodeShortString(String(str));

const ZERO_ADDRESS = "0x0";
const pvpSessionCursorKey = () => `zapfc:lastPvpSessionId:${CONTRACTS.pvp_actions || "none"}`;
const STARK_FIELD_PRIME = BigInt("0x800000000000011000000000000000000000000000000000000000000000001");

const asBigInt = (value) => {
  try {
    if (value === undefined || value === null) return null;
    return BigInt(value);
  } catch {
    return null;
  }
};

const sameAddress = (a, b) => {
  const aa = asBigInt(a ?? ZERO_ADDRESS);
  const bb = asBigInt(b ?? ZERO_ADDRESS);
  return aa !== null && bb !== null && aa === bb;
};

const normalizeFelt = (value) => {
  const felt = asBigInt(value);
  if (felt === null) throw new Error(`Invalid felt value: ${String(value)}`);
  const normalized = ((felt % STARK_FIELD_PRIME) + STARK_FIELD_PRIME) % STARK_FIELD_PRIME;
  return normalized;
};

const feltHex = (value) => num.toHex(normalizeFelt(value));

export const makePvpSalt = () => {
  const bytes = new Uint8Array(31);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) + BigInt(byte);
  if (value === 0n) value = BigInt(Date.now());
  return feltHex(value);
};

export const computePvpCommitHash = ({
  action,
  salt,
  playerAddress,
  sessionId,
  turnNumber,
}) => hash.computePoseidonHashOnElements([
  feltHex(action),
  feltHex(salt),
  feltHex(playerAddress),
  feltHex(sessionId),
  feltHex(turnNumber),
]);

const decodeFeltString = (value) => {
  try {
    return value ? shortString.decodeShortString(value) : null;
  } catch {
    return null;
  }
};

const waitForTx = (provider, txHash) => {
  if (!provider || !txHash) return null;
  return provider.waitForTransaction(txHash);
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const rememberPvpSessionId = (sessionId) => {
  try {
    if (sessionId) localStorage.setItem(pvpSessionCursorKey(), sessionId.toString());
  } catch {}
};

const rememberedPvpSessionId = () => {
  try {
    return Number(localStorage.getItem(pvpSessionCursorKey()) || 0);
  } catch {
    return 0;
  }
};

const eventValues = (receipt) => {
  const out = [];
  for (const event of receipt?.events || []) {
    out.push(...(event.keys || []), ...(event.data || []));
  }
  return out;
};

export const getTransactionErrorMessage = (error) => {
  const candidates = [
    error?.message,
    error?.error?.message,
    error?.data?.message,
    error?.response?.data?.message,
    error?.cause?.message,
  ].filter((value) => typeof value === "string" && value.trim());

  if (candidates.length > 0) return candidates[0];

  const seen = new WeakSet();
  const findMessage = (value, depth = 0) => {
    if (depth > 4 || value === null || value === undefined) return null;
    if (typeof value === "string" && value.trim()) return value;
    if (typeof value !== "object") return null;
    if (seen.has(value)) return null;
    seen.add(value);

    for (const key of ["message", "error", "reason", "data", "response", "cause", "details"]) {
      const message = findMessage(value[key], depth + 1);
      if (message) return message;
    }
    return null;
  };

  const nestedMessage = findMessage(error);
  if (nestedMessage) return nestedMessage;

  return "Transaction could not be submitted.";
};

export const isAlreadyRegisteredError = (error) =>
  getTransactionErrorMessage(error).includes("Already registered");

export const isRpcConnectionError = (error) =>
  /failed to fetch|connection closed|networkerror|rpc provider|gateway|timeout/i.test(
    getTransactionErrorMessage(error),
  );

export const isCartridgeSponsorshipError = (error) =>
  /sponsorship failed|avnu sponsorship|service not available/i.test(
    getTransactionErrorMessage(error),
  );

export async function getPlayerRegistry(provider, walletAddress) {
  if (!provider || !walletAddress) return null;

  try {
    const result = await provider.callContract({
      contractAddress: CONTRACTS.player_actions,
      entrypoint: "get_player",
      calldata: [String(walletAddress)],
    });
    const registered = Number(result[2] || 0) === 1;
    if (!registered) return null;

    return {
      wallet: result[0],
      club_name: result[1],
      clubName: decodeFeltString(result[1]),
      registered,
      rep: Number(result[3] || 0),
      wins: Number(result[4] || 0),
      losses: Number(result[5] || 0),
      draws: Number(result[6] || 0),
      streak: Number(result[7] || 0),
      bestStreak: Number(result[8] || 0),
      coins: Number(result[9] || 0),
      totalGoals: Number(result[10] || 0),
      cleanSheets: Number(result[11] || 0),
      total_matches: Number(result[12] || 0),
    };
  } catch {
    return null;
  }
}

const validatePvpSession = async (provider, sessionId, playerAddress, options = {}) => {
  if (!sessionId || sessionId <= 0n) return null;
  const session = await getPvpSession(provider, sessionId);
  if (!session || session.sessionId !== sessionId) return null;

  const matchesHome = sameAddress(session.home, playerAddress);
  const matchesAway = sameAddress(session.away, playerAddress);
  if (options.role === "home" && !matchesHome) return null;
  if (options.role === "away" && !matchesAway) return null;
  if (!options.role && !matchesHome && !matchesAway) return null;

  rememberPvpSessionId(sessionId);
  return sessionId;
};

const findLatestPvpSessionId = async (provider, playerAddress, receipt, options = {}) => {
  const minSessionId = BigInt(options.afterSessionId || 0);
  const likelyIds = eventValues(receipt)
    .map(asBigInt)
    .filter((value) => value && value > 0n && value <= 1_000_000n)
    .sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));

  for (const id of [...new Set(likelyIds.map((id) => id.toString()))].map(BigInt)) {
    const valid = await validatePvpSession(provider, id, playerAddress, options);
    if (valid) return valid;
  }

  const cursor = Math.max(Number(minSessionId), rememberedPvpSessionId(), 0);
  const start = Math.max(cursor - 256, 1);
  const end = cursor + 512;
  let latest = null;
  for (let id = start; id <= end; id += 1) {
    const valid = await validatePvpSession(provider, BigInt(id), playerAddress, options);
    if (valid) latest = valid;
  }
  return latest;
};

/** Read a game session from the world via a view call. */
export async function getSession(provider, sessionId) {
  if (!provider || !sessionId) return null;
  try {
    const result = await provider.callContract({
      contractAddress: CONTRACTS.game_actions,
      entrypoint: "get_session",
      calldata: [String(sessionId)],
    });
    // result is an array of felts: [session_id, player, cpu_power, state, stats_packed, vrf_request_id]
    return {
      sessionId:    BigInt(result[0]),
      player:       result[1],
      cpuPower:     Number(result[2]),
      state:        BigInt(result[3]),
      statsPacked:  Number(result[4]),
      vrfRequestId: BigInt(result[5]),
    };
  } catch {
    return null;
  }
}

export async function getActiveSession(provider, playerAddress) {
  if (!provider || !playerAddress) return null;
  try {
    const result = await provider.callContract({
      contractAddress: CONTRACTS.game_actions,
      entrypoint: "get_active_session",
      calldata: [String(playerAddress)],
    });
    const sessionId = BigInt(result[1] || 0);
    return sessionId > 0n ? getSession(provider, sessionId) : null;
  } catch {
    return null;
  }
}

/** Read a PVP session from the PVP action contract. */
export async function getPvpSession(provider, sessionId) {
  if (!provider || !sessionId || !CONTRACTS.pvp_actions) return null;
  try {
    const result = await provider.callContract({
      contractAddress: CONTRACTS.pvp_actions,
      entrypoint: "get_session",
      calldata: [String(sessionId)],
    });
    return {
      sessionId:    BigInt(result[0]),
      home:         result[1],
      away:         result[2],
      lobbyStatus:  Number(result[3]),
      state:        BigInt(result[4]),
      turnStage:    Number(result[5]),
      turnDeadline: BigInt(result[6]),
      createdAt:    BigInt(result[7]),
      stateFields:  unpackState(result[4]),
    };
  } catch {
    return null;
  }
}

/** Unpack state u64 into its 7 fields (mirrors pack_state in utils.cairo). */
export function unpackState(state) {
  const s = BigInt(state);
  return {
    turnNumber:    Number((s >> 0n)  & 0xFFn),
    half:          Number((s >> 8n)  & 0xFFn),
    currentPhase:  Number((s >> 16n) & 0xFFn),  // 0=MF 1=ATK 2=DEF
    scoreH:        Number((s >> 24n) & 0xFFn),
    scoreA:        Number((s >> 32n) & 0xFFn),
    status:        Number((s >> 40n) & 0xFFn),  // 0=active 1=halftime 2=finished 3=claimed
    pendingAction: Number((s >> 48n) & 0xFFn),  // 255 = none
  };
}

/** Unpack stats_packed u32 into atk/mid/def. */
export function unpackStats(packed) {
  const p = Number(packed);
  return {
    atk: (p >> 0)  & 0xFF,
    mid: (p >> 8)  & 0xFF,
    def: (p >> 16) & 0xFF,
  };
}

// ── PlayerActions ─────────────────────────────────────────────────────────────

/**
 * Register a new player.
 * Call once on first wallet connection if player isn't registered yet.
 */
export async function registerPlayer(account, clubName) {
  try {
    console.log("registerPlayer executing with clubName:", clubName, "account:", account?.address);
    const tx = await account.execute([{
      contractAddress: CONTRACTS.player_actions,
      entrypoint: "register_player",
      calldata: [toFelt(clubName)],
    }]);
    console.log("registerPlayer response tx:", tx);
    return tx;
  } catch (e) {
    console.error("registerPlayer failed:", getTransactionErrorMessage(e), e);
    if (isAlreadyRegisteredError(e)) {
      return { alreadyRegistered: true };
    }
    throw e;
  }
}

/** Switch formation. formationId is a felt252 constant — pass as hex string. */
export async function setFormation(account, formationId) {
  return account.execute({
    contractAddress: CONTRACTS.player_actions,
    entrypoint: "set_formation",
    calldata: [formationId],
  });
}

/**
 * Equip a card as starter for its role.
 * role must match felt252 values: 'striker' | 'midfielder' | 'defender'
 */
export async function equipStarter(account, cardId, role) {
  return account.execute({
    contractAddress: CONTRACTS.player_actions,
    entrypoint: "equip_starter",
    calldata: [String(cardId), toFelt(role)],
  });
}

export async function unequipStarter(account, role) {
  return account.execute({
    contractAddress: CONTRACTS.player_actions,
    entrypoint: "unequip_starter",
    calldata: [toFelt(role)],
  });
}

// ── GameActions ───────────────────────────────────────────────────────────────

/**
 * Start a new game against a CPU opponent.
 * cpuIdx: 0–6 (lower = harder, from constants.cairo).
 * Reads the active-session mapping after transaction confirmation.
 */
export async function startGame(account, provider, cpuIdx = 3) {
  if (!account) throw new Error("No account for startGame");
  if (!provider) throw new Error("No provider for startGame");
  
  const tx = await account.execute({
    contractAddress: CONTRACTS.game_actions,
    entrypoint: "start_game",
    calldata: [String(cpuIdx)],
  });

  await waitForTx(provider, tx.transaction_hash);
  const session = await getActiveSession(provider, account.address);
  const sessionId = session?.sessionId;
  if (!sessionId) throw new Error("Game started, but no active session was found");
  return { txHash: tx.transaction_hash, sessionId };
}
/** Resolve a deterministic solo turn atomically. */
export async function submitTurnAction(account, sessionId, actionIdx) {
  return account.execute({
    contractAddress: CONTRACTS.game_actions,
    entrypoint: "submit_turn_action",
    calldata: [
      String(sessionId),
      String(actionIdx),
    ],
  });
}

/** Advance to second half after halftime screen. */
export async function continueAfterHalftime(account, sessionId) {
  return account.execute({
    contractAddress: CONTRACTS.game_actions,
    entrypoint: "continue_after_halftime",
    calldata: [String(sessionId)],
  });
}

/** Claim rewards at the end of a finished game. */
export async function claimGameReward(account, sessionId) {
  return account.execute({
    contractAddress: CONTRACTS.game_actions,
    entrypoint: "claim_game_reward",
    calldata: [String(sessionId)],
  });
}

// ── PvpActions ────────────────────────────────────────────────────────────────

const requirePvpContract = () => {
  if (!CONTRACTS.pvp_actions) throw new Error("PVP contract missing from manifest");
};

export async function createPvpRoom(account, provider) {
  if (!account) throw new Error("No account for createPvpRoom");
  if (!provider) throw new Error("No provider for createPvpRoom");
  requirePvpContract();

  const afterSessionId = rememberedPvpSessionId();
  const tx = await account.execute({
    contractAddress: CONTRACTS.pvp_actions,
    entrypoint: "create_room",
    calldata: [],
  });
  const receipt = await waitForTx(provider, tx.transaction_hash);
  let sessionId = await findLatestPvpSessionId(provider, account.address, receipt, {
    afterSessionId,
    role: "home",
  });

  if (!sessionId) {
    throw new Error(`PVP room created, but no session id was found. Tx: ${tx.transaction_hash}`);
  }
  return {
    txHash: tx.transaction_hash,
    sessionId,
    session: await getPvpSession(provider, sessionId),
  };
}

export async function joinPvpRoom(account, provider, sessionId) {
  if (!account) throw new Error("No account for joinPvpRoom");
  if (!provider) throw new Error("No provider for joinPvpRoom");
  requirePvpContract();

  const tx = await account.execute({
    contractAddress: CONTRACTS.pvp_actions,
    entrypoint: "join_room",
    calldata: [String(sessionId)],
  });
  await waitForTx(provider, tx.transaction_hash);
  rememberPvpSessionId(sessionId);
  return { txHash: tx.transaction_hash, session: await getPvpSession(provider, sessionId) };
}

export async function cancelPvpRoom(account, provider, sessionId) {
  if (!account) throw new Error("No account for cancelPvpRoom");
  requirePvpContract();

  const tx = await account.execute({
    contractAddress: CONTRACTS.pvp_actions,
    entrypoint: "cancel_room",
    calldata: [String(sessionId)],
  });
  await waitForTx(provider, tx.transaction_hash);
  return { txHash: tx.transaction_hash, session: await getPvpSession(provider, sessionId) };
}

export async function commitPvpTurn(account, provider, sessionId, action, salt, turnNumber) {
  if (!account) throw new Error("No account for commitPvpTurn");
  requirePvpContract();

  const commitHash = computePvpCommitHash({
    action,
    salt,
    playerAddress: account.address,
    sessionId,
    turnNumber,
  });
  const tx = await account.execute({
    contractAddress: CONTRACTS.pvp_actions,
    entrypoint: "commit_turn",
    calldata: [String(sessionId), commitHash],
  });
  await waitForTx(provider, tx.transaction_hash);
  return {
    txHash: tx.transaction_hash,
    commitHash,
    salt: feltHex(salt),
    session: await getPvpSession(provider, sessionId),
  };
}

export async function revealPvpTurn(account, provider, sessionId, action, salt) {
  if (!account) throw new Error("No account for revealPvpTurn");
  requirePvpContract();

  const tx = await account.execute({
    contractAddress: CONTRACTS.pvp_actions,
    entrypoint: "reveal_turn",
    calldata: [String(sessionId), String(action), feltHex(salt)],
  });
  await waitForTx(provider, tx.transaction_hash);
  return { txHash: tx.transaction_hash, session: await getPvpSession(provider, sessionId) };
}

export async function continuePvpAfterHalftime(account, provider, sessionId) {
  if (!account) throw new Error("No account for continuePvpAfterHalftime");
  requirePvpContract();

  const tx = await account.execute({
    contractAddress: CONTRACTS.pvp_actions,
    entrypoint: "continue_after_halftime",
    calldata: [String(sessionId)],
  });
  await waitForTx(provider, tx.transaction_hash);
  return { txHash: tx.transaction_hash, session: await getPvpSession(provider, sessionId) };
}

export async function claimPvpTimeout(account, provider, sessionId) {
  if (!account) throw new Error("No account for claimPvpTimeout");
  requirePvpContract();

  const tx = await account.execute({
    contractAddress: CONTRACTS.pvp_actions,
    entrypoint: "claim_timeout",
    calldata: [String(sessionId)],
  });
  await waitForTx(provider, tx.transaction_hash);
  return { txHash: tx.transaction_hash, session: await getPvpSession(provider, sessionId) };
}

// ── MarketActions ─────────────────────────────────────────────────────────────

/** Buy a card directly from the shop at its fixed price. */
export async function purchaseCardFromShop(account, cardId) {
  return account.execute({
    contractAddress: CONTRACTS.market_actions,
    entrypoint: "purchase_card_from_shop",
    calldata: [String(cardId)],
  });
}

/** Sell a card back to the shop for 50% refund. */
export async function sellCardToShop(account, cardId) {
  return account.execute({
    contractAddress: CONTRACTS.market_actions,
    entrypoint: "sell_card_to_shop",
    calldata: [String(cardId)],
  });
}
