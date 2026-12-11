import type { Session } from './sessionManager';
import {
  cancelLinkSession,
  createBrowserLinkRuntime,
  exchangeMysteryGift,
  InMemoryLinkHub,
  markMysteryGiftCleared,
  openLinkSession,
  recordUnionRoomInteraction,
  setLinkReady,
  tickLinkSession,
  transferEReaderData,
  type BrowserLinkRuntime,
  type EReaderPayload,
  type EReaderResult,
  type LinkActivity,
  type LinkSessionRequest,
  type LinkSessionView,
  type LinkTransportKind,
  type MysteryGiftPayload,
  type MysteryGiftResult
} from '../game/browserLink';
import { addPokedexCaughtSpecies, cloneFieldPokemon } from '../game/pokemonStorage';

export interface TextApiLinkOpenRequest {
  readonly roomId: string;
  readonly activity: LinkActivity;
  readonly transport: LinkTransportKind;
  readonly minPlayers?: number;
  readonly maxPlayers?: number;
}

export interface TextApiLinkReadyRequest {
  readonly ready: boolean;
}

export interface TextApiMysteryGiftRequest {
  readonly payload?: MysteryGiftPayload;
}

export interface TextApiEReaderRequest {
  readonly mode: 'send' | 'recv' | 'cancel';
  readonly payload?: EReaderPayload;
}

export interface TextApiLinkTradeRequest {
  readonly remoteSessionId: string;
  readonly localPartyIndex: number;
  readonly remotePartyIndex: number;
}

export interface TextApiLinkTradeResult {
  readonly status: 'completed';
  readonly message: string;
  readonly localReceivedSpecies: string;
  readonly remoteReceivedSpecies: string;
  readonly localPartyIndex: number;
  readonly remotePartyIndex: number;
}

export interface TextApiLinkBattleResultRequest {
  readonly outcome: 'win' | 'loss' | 'draw';
  readonly remoteSessionId?: string;
}

export interface TextApiLinkBattleResult {
  readonly status: 'recorded';
  readonly outcome: 'win' | 'loss' | 'draw';
  readonly stats: {
    readonly wins: number;
    readonly losses: number;
    readonly draws: number;
  };
}

export interface TextApiUnionRoomInteractionRequest {
  readonly interaction?: 'greet' | 'trainerCard' | 'chat' | 'battleRequest' | 'tradeRequest';
}

export interface TextApiUnionRoomInteractionResult {
  readonly status: 'recorded';
  readonly interaction: 'greet' | 'trainerCard' | 'chat' | 'battleRequest' | 'tradeRequest';
  readonly interactionCount: number;
}

const LINK_ACTIVITIES = new Set<LinkActivity>([
  'singleBattle',
  'doubleBattle',
  'multiBattle',
  'trade',
  'unionRoom',
  'mysteryGift',
  'eReader',
  'trainerTower'
]);

const LINK_TRANSPORTS = new Set<LinkTransportKind>(['cable', 'wireless', 'eReader']);

const DEFAULT_PLAYERS_BY_ACTIVITY: Record<LinkActivity, { minPlayers: number; maxPlayers: number }> = {
  singleBattle: { minPlayers: 2, maxPlayers: 2 },
  doubleBattle: { minPlayers: 2, maxPlayers: 2 },
  multiBattle: { minPlayers: 4, maxPlayers: 4 },
  trade: { minPlayers: 2, maxPlayers: 2 },
  unionRoom: { minPlayers: 2, maxPlayers: 5 },
  mysteryGift: { minPlayers: 2, maxPlayers: 2 },
  eReader: { minPlayers: 1, maxPlayers: 2 },
  trainerTower: { minPlayers: 1, maxPlayers: 2 }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object';

export const isTextApiLinkOpenRequest = (value: unknown): value is TextApiLinkOpenRequest => {
  if (!isRecord(value)) {
    return false;
  }
  return typeof value.roomId === 'string'
    && value.roomId.length > 0
    && LINK_ACTIVITIES.has(value.activity as LinkActivity)
    && LINK_TRANSPORTS.has(value.transport as LinkTransportKind)
    && (value.minPlayers === undefined || (Number.isInteger(value.minPlayers) && Number(value.minPlayers) >= 1))
    && (value.maxPlayers === undefined || (Number.isInteger(value.maxPlayers) && Number(value.maxPlayers) >= 1));
};

export const isTextApiLinkReadyRequest = (value: unknown): value is TextApiLinkReadyRequest =>
  isRecord(value) && typeof value.ready === 'boolean';

const isMysteryGiftPayload = (value: unknown): value is MysteryGiftPayload => {
  if (!isRecord(value)) {
    return false;
  }
  return (value.kind === 'wonderCard' || value.kind === 'wonderNews')
    && typeof value.id === 'string'
    && value.id.length > 0
    && typeof value.title === 'string'
    && value.title.length > 0;
};

export const isTextApiMysteryGiftRequest = (value: unknown): value is TextApiMysteryGiftRequest =>
  isRecord(value) && (value.payload === undefined || isMysteryGiftPayload(value.payload));

const isEReaderPayload = (value: unknown): value is EReaderPayload => {
  if (!isRecord(value)) {
    return false;
  }
  return typeof value.cardId === 'string'
    && value.cardId.length > 0
    && Number.isInteger(value.checksum)
    && Array.isArray(value.words)
    && value.words.every((word) => Number.isInteger(word) && Number(word) >= 0);
};

export const isTextApiEReaderRequest = (value: unknown): value is TextApiEReaderRequest => {
  if (!isRecord(value) || (value.mode !== 'send' && value.mode !== 'recv' && value.mode !== 'cancel')) {
    return false;
  }
  return value.payload === undefined || isEReaderPayload(value.payload);
};

export const isTextApiLinkTradeRequest = (value: unknown): value is TextApiLinkTradeRequest =>
  isRecord(value)
  && typeof value.remoteSessionId === 'string'
  && value.remoteSessionId.length > 0
  && Number.isInteger(value.localPartyIndex)
  && Number(value.localPartyIndex) >= 0
  && Number.isInteger(value.remotePartyIndex)
  && Number(value.remotePartyIndex) >= 0;

export const isTextApiLinkBattleResultRequest = (value: unknown): value is TextApiLinkBattleResultRequest =>
  isRecord(value)
  && (value.outcome === 'win' || value.outcome === 'loss' || value.outcome === 'draw')
  && (value.remoteSessionId === undefined || (typeof value.remoteSessionId === 'string' && value.remoteSessionId.length > 0));

export const isTextApiUnionRoomInteractionRequest = (value: unknown): value is TextApiUnionRoomInteractionRequest =>
  isRecord(value)
  && (
    value.interaction === undefined
    || value.interaction === 'greet'
    || value.interaction === 'trainerCard'
    || value.interaction === 'chat'
    || value.interaction === 'battleRequest'
    || value.interaction === 'tradeRequest'
  );

export class TextApiLinkSessionManager {
  private readonly hub = new InMemoryLinkHub();
  private readonly runtimes = new Map<string, BrowserLinkRuntime>();

  open(session: Session, body: TextApiLinkOpenRequest): LinkSessionView {
    const defaults = DEFAULT_PLAYERS_BY_ACTIVITY[body.activity];
    const request: LinkSessionRequest = {
      roomId: body.roomId,
      activity: body.activity,
      transport: body.transport,
      minPlayers: body.minPlayers ?? defaults.minPlayers,
      maxPlayers: body.maxPlayers ?? defaults.maxPlayers
    };
    this.validatePlayerRange(request);
    const runtime = this.getRuntime(session);
    const view = openLinkSession(runtime, request);
    return view.status === 'unsupported' ? view : tickLinkSession(runtime, view.sessionId);
  }

  tick(session: Session, linkSessionId: string): LinkSessionView {
    return tickLinkSession(this.getRuntime(session), linkSessionId);
  }

  ready(session: Session, linkSessionId: string, ready: boolean): LinkSessionView {
    return setLinkReady(this.getRuntime(session), linkSessionId, ready);
  }

  cancel(session: Session, linkSessionId: string): LinkSessionView {
    return cancelLinkSession(this.getRuntime(session), linkSessionId);
  }

  mysteryGift(session: Session, linkSessionId: string, payload?: MysteryGiftPayload): MysteryGiftResult {
    const result = exchangeMysteryGift(this.getRuntime(session), linkSessionId, payload);
    if (result.status === 'received') {
      const scriptRuntime = session.gameSession.getRuntimeState().scriptRuntime;
      markMysteryGiftCleared({
        vars: scriptRuntime.vars,
        flags: scriptRuntime.flags,
        newGame: scriptRuntime.newGame
      });
    }
    return result;
  }

  eReader(session: Session, linkSessionId: string, body: TextApiEReaderRequest): EReaderResult {
    return transferEReaderData(this.getRuntime(session), linkSessionId, body.payload ?? null, body.mode);
  }

  trade(localSession: Session, remoteSession: Session, linkSessionId: string, body: TextApiLinkTradeRequest): TextApiLinkTradeResult {
    this.requireEstablishedActivity(localSession, linkSessionId, 'trade');
    this.requireEstablishedActivity(remoteSession, linkSessionId, 'trade');
    const localRuntime = localSession.gameSession.getRuntimeState().scriptRuntime;
    const remoteRuntime = remoteSession.gameSession.getRuntimeState().scriptRuntime;
    const localPokemon = localRuntime.party[body.localPartyIndex];
    const remotePokemon = remoteRuntime.party[body.remotePartyIndex];
    if (!localPokemon || !remotePokemon) {
      throw new Error('Trade party indexes must reference existing Pokémon.');
    }

    localRuntime.party[body.localPartyIndex] = cloneFieldPokemon({
      ...remotePokemon,
      otName: remotePokemon.otName ?? remoteRuntime.startMenu.playerName
    });
    remoteRuntime.party[body.remotePartyIndex] = cloneFieldPokemon({
      ...localPokemon,
      otName: localPokemon.otName ?? localRuntime.startMenu.playerName
    });
    addPokedexCaughtSpecies(localRuntime.pokedex, remotePokemon.species);
    addPokedexCaughtSpecies(remoteRuntime.pokedex, localPokemon.species);

    return {
      status: 'completed',
      message: `${localRuntime.startMenu.playerName} traded ${localPokemon.species} for ${remotePokemon.species}.`,
      localReceivedSpecies: remotePokemon.species,
      remoteReceivedSpecies: localPokemon.species,
      localPartyIndex: body.localPartyIndex,
      remotePartyIndex: body.remotePartyIndex
    };
  }

  recordBattleResult(session: Session, linkSessionId: string, body: TextApiLinkBattleResultRequest): TextApiLinkBattleResult {
    const view = this.requireEstablishedBattle(session, linkSessionId);
    void view;
    const stats = this.incrementLinkBattleStats(session, body.outcome);
    return { status: 'recorded', outcome: body.outcome, stats };
  }

  recordUnionRoomInteraction(session: Session, linkSessionId: string, body: TextApiUnionRoomInteractionRequest): TextApiUnionRoomInteractionResult {
    this.requireEstablishedActivity(session, linkSessionId, 'unionRoom');
    const scriptRuntime = session.gameSession.getRuntimeState().scriptRuntime;
    recordUnionRoomInteraction({
      vars: scriptRuntime.vars,
      flags: scriptRuntime.flags,
      newGame: scriptRuntime.newGame
    });
    const interaction = body.interaction ?? 'greet';
    scriptRuntime.gameStats.GAME_STAT_NUM_UNION_ROOM_INTERACTIONS =
      (scriptRuntime.gameStats.GAME_STAT_NUM_UNION_ROOM_INTERACTIONS ?? 0) + 1;
    return {
      status: 'recorded',
      interaction,
      interactionCount: scriptRuntime.vars.unionRoomNum ?? 0
    };
  }

  forgetSession(sessionId: string): void {
    this.runtimes.delete(sessionId);
  }

  private getRuntime(session: Session): BrowserLinkRuntime {
    const existing = this.runtimes.get(session.id);
    const runtimeState = session.gameSession.getRuntimeState();
    const scriptRuntime = runtimeState.scriptRuntime;
    if (existing) {
      existing.profile.trainerName = scriptRuntime.startMenu.playerName || session.id.slice(0, 8).toUpperCase();
      existing.profile.partyCount = scriptRuntime.party.length;
      existing.profile.hasPokedex = scriptRuntime.startMenu.hasPokedex;
      existing.profile.hasWonderCard = scriptRuntime.flags.has('FLAG_MYSTERY_GIFT_DONE');
      return existing;
    }
    const runtime = createBrowserLinkRuntime({
      clientId: session.id,
      trainerName: scriptRuntime.startMenu.playerName || session.id.slice(0, 8).toUpperCase(),
      partyCount: scriptRuntime.party.length,
      hasPokedex: scriptRuntime.startMenu.hasPokedex,
      hasWirelessAdapter: true,
      hasWonderCard: scriptRuntime.flags.has('FLAG_MYSTERY_GIFT_DONE'),
      mysteryGiftEnabled: true
    }, this.hub);
    this.runtimes.set(session.id, runtime);
    return runtime;
  }

  private validatePlayerRange(request: LinkSessionRequest): void {
    if (request.minPlayers > request.maxPlayers) {
      throw new Error('minPlayers must be less than or equal to maxPlayers.');
    }
  }

  private requireEstablishedActivity(session: Session, linkSessionId: string, activity: LinkActivity): LinkSessionView {
    const runtime = this.getRuntime(session);
    const active = runtime.sessions.get(linkSessionId);
    if (!active || active.request.activity !== activity) {
      throw new Error(`Link session ${linkSessionId} is not a ${activity} session.`);
    }
    const view = tickLinkSession(runtime, linkSessionId);
    if (view.status !== 'established') {
      throw new Error(`Link session ${linkSessionId} is not established.`);
    }
    return view;
  }

  private requireEstablishedBattle(session: Session, linkSessionId: string): LinkSessionView {
    const runtime = this.getRuntime(session);
    const active = runtime.sessions.get(linkSessionId);
    if (!active || (active.request.activity !== 'singleBattle' && active.request.activity !== 'doubleBattle' && active.request.activity !== 'multiBattle')) {
      throw new Error(`Link session ${linkSessionId} is not a battle session.`);
    }
    const view = tickLinkSession(runtime, linkSessionId);
    if (view.status !== 'established') {
      throw new Error(`Link session ${linkSessionId} is not established.`);
    }
    return view;
  }

  private incrementLinkBattleStats(session: Session, outcome: 'win' | 'loss' | 'draw'): { wins: number; losses: number; draws: number } {
    const gameStats = session.gameSession.getRuntimeState().scriptRuntime.gameStats;
    if (outcome === 'win') {
      gameStats.GAME_STAT_LINK_BATTLE_WINS = Math.min(9999, (gameStats.GAME_STAT_LINK_BATTLE_WINS ?? 0) + 1);
    } else if (outcome === 'loss') {
      gameStats.GAME_STAT_LINK_BATTLE_LOSSES = Math.min(9999, (gameStats.GAME_STAT_LINK_BATTLE_LOSSES ?? 0) + 1);
    } else {
      gameStats.GAME_STAT_LINK_BATTLE_DRAWS = Math.min(9999, (gameStats.GAME_STAT_LINK_BATTLE_DRAWS ?? 0) + 1);
    }
    return {
      wins: gameStats.GAME_STAT_LINK_BATTLE_WINS ?? 0,
      losses: gameStats.GAME_STAT_LINK_BATTLE_LOSSES ?? 0,
      draws: gameStats.GAME_STAT_LINK_BATTLE_DRAWS ?? 0
    };
  }
}
