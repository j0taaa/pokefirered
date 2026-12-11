import type { Session } from './sessionManager';
import { addBagItem, checkBagHasItem, removeBagItem } from '../game/bag';
import { gBerries, gBerryCrush_BerryData } from '../game/decompBerry';
import { getBerryPowder, giveBerryPowder } from '../game/decompBerryPowder';
import {
  Cmd_TabulateResults,
  FIRST_BERRY_INDEX,
  LAST_BERRY_INDEX,
  MAX_TIME,
  StartBerryCrush,
  createBerryCrushRuntime
} from '../game/decompBerryCrush';
import {
  GetPrizeItemId,
  GetPrizeQuantity,
  SavePokeJump,
  TryGivePrize as TryGivePokemonJumpPrize,
  createPokemonJumpRuntime
} from '../game/decompPokemonJump';
import {
  BERRY_BLUE,
  BERRY_GOLD,
  BERRY_GREEN,
  GetHighestBerryResult,
  GetHighestScore,
  GetPrizeItemId as GetDodrioPrizeItemId,
  SetScoreResults,
  TryGivePrize as TryGiveDodrioPrize,
  TryUpdateRecords as TryUpdateDodrioRecords,
  createDodrioBerryPickingRuntime
} from '../game/decompDodrioBerryPicking';

export interface TextApiPokemonJumpPlayRequest {
  readonly score: number;
  readonly jumpsInRow?: number;
  readonly excellentsInRow?: number;
  readonly randomValue?: number;
}

export interface TextApiPokemonJumpPlayResult {
  readonly score: number;
  readonly jumpsInRow: number;
  readonly excellentsInRow: number;
  readonly recordUpdated: boolean;
  readonly prize: {
    readonly awarded: boolean;
    readonly itemId: string | null;
    readonly quantity: number;
  };
}

export interface TextApiDodrioBerryPickingPlayRequest {
  readonly blueBerries?: number;
  readonly greenBerries?: number;
  readonly goldBerries?: number;
  readonly players?: number;
}

export interface TextApiDodrioBerryPickingPlayResult {
  readonly score: number;
  readonly berriesPicked: number;
  readonly recordUpdated: boolean;
  readonly prize: {
    readonly awarded: boolean;
    readonly rawItemId: number | null;
    readonly itemId: string | null;
    readonly quantity: number;
  };
}

export interface TextApiBerryCrushPlayRequest {
  readonly berryItemId?: string;
  readonly berryId?: number;
  readonly players?: number;
  readonly timeFrames?: number;
  readonly totalAPresses?: number;
  readonly powder?: number;
  readonly bigSparkles?: number;
  readonly bigSparkleChecks?: number;
  readonly playerPresses?: readonly number[];
  readonly playerPressFrames?: readonly number[];
  readonly randomPageId?: number;
}

export interface TextApiBerryCrushPlayResult {
  readonly berryItemId: string | null;
  readonly berryId: number;
  readonly berryConsumed: boolean;
  readonly players: number;
  readonly timeFrames: number;
  readonly powderBefore: number;
  readonly powderAwarded: number;
  readonly powderAfter: number;
  readonly noRoomForPowder: boolean;
  readonly newRecord: boolean;
  readonly silkiness: number;
  readonly totalAPresses: number;
  readonly targetPressesPerSecond: number;
  readonly randomPageId: number;
  readonly rankings: {
    readonly presses: readonly number[];
    readonly bonus: readonly number[];
  };
}

const POKEMON_JUMP_PRIZE_ITEMS = new Map<number, string>([
  [138, 'ITEM_LEPPA_BERRY'],
  [141, 'ITEM_LUM_BERRY'],
  [142, 'ITEM_SITRUS_BERRY'],
  [143, 'ITEM_FIGY_BERRY'],
  [144, 'ITEM_WIKI_BERRY'],
  [145, 'ITEM_MAGO_BERRY'],
  [146, 'ITEM_AGUAV_BERRY'],
  [147, 'ITEM_IAPAPA_BERRY']
]);

const BERRY_ITEM_TO_CRUSH_ID = new Map(gBerries.map((berry) => [berry.itemConstant, berry.itemId - FIRST_BERRY_INDEX]));
const BERRY_NUMERIC_ID_TO_ITEM_ID = new Map(gBerries.map((berry) => [berry.itemId, berry.itemConstant]));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object';

const isNonNegativeInteger = (value: unknown): value is number =>
  Number.isInteger(value) && Number(value) >= 0;

export const isTextApiPokemonJumpPlayRequest = (value: unknown): value is TextApiPokemonJumpPlayRequest =>
  isRecord(value)
  && isNonNegativeInteger(value.score)
  && (value.jumpsInRow === undefined || isNonNegativeInteger(value.jumpsInRow))
  && (value.excellentsInRow === undefined || isNonNegativeInteger(value.excellentsInRow))
  && (value.randomValue === undefined || isNonNegativeInteger(value.randomValue));

export const isTextApiDodrioBerryPickingPlayRequest = (value: unknown): value is TextApiDodrioBerryPickingPlayRequest =>
  isRecord(value)
  && (value.blueBerries === undefined || isNonNegativeInteger(value.blueBerries))
  && (value.greenBerries === undefined || isNonNegativeInteger(value.greenBerries))
  && (value.goldBerries === undefined || isNonNegativeInteger(value.goldBerries))
  && (value.players === undefined || (Number.isInteger(value.players) && Number(value.players) >= 1 && Number(value.players) <= 5));

const isIntegerInRange = (value: unknown, min: number, max: number): value is number =>
  Number.isInteger(value) && Number(value) >= min && Number(value) <= max;

const isNonNegativeIntegerArray = (value: unknown): value is readonly number[] =>
  Array.isArray(value) && value.every(isNonNegativeInteger);

export const isTextApiBerryCrushPlayRequest = (value: unknown): value is TextApiBerryCrushPlayRequest =>
  isRecord(value)
  && (
    typeof value.berryItemId === 'string'
    || isIntegerInRange(value.berryId, 0, LAST_BERRY_INDEX - FIRST_BERRY_INDEX)
  )
  && (value.berryItemId === undefined || typeof value.berryItemId === 'string')
  && (value.berryId === undefined || isIntegerInRange(value.berryId, 0, LAST_BERRY_INDEX - FIRST_BERRY_INDEX))
  && (value.players === undefined || isIntegerInRange(value.players, 2, 5))
  && (value.timeFrames === undefined || isIntegerInRange(value.timeFrames, 1, MAX_TIME))
  && (value.totalAPresses === undefined || isNonNegativeInteger(value.totalAPresses))
  && (value.powder === undefined || isNonNegativeInteger(value.powder))
  && (value.bigSparkles === undefined || isNonNegativeInteger(value.bigSparkles))
  && (value.bigSparkleChecks === undefined || isNonNegativeInteger(value.bigSparkleChecks))
  && (value.playerPresses === undefined || isNonNegativeIntegerArray(value.playerPresses))
  && (value.playerPressFrames === undefined || isNonNegativeIntegerArray(value.playerPressFrames))
  && (value.randomPageId === undefined || isNonNegativeInteger(value.randomPageId));

const defaultPressesForPlayers = (total: number, players: number): number[] => {
  const base = Math.trunc(total / players);
  let remainder = total % players;
  return Array.from({ length: players }, () => base + (remainder-- > 0 ? 1 : 0));
};

const clampArrayValue = (values: readonly number[] | undefined, index: number, fallback: number): number =>
  values?.[index] ?? fallback;

export class TextApiMinigameSessionManager {
  playPokemonJump(session: Session, body: TextApiPokemonJumpPlayRequest): TextApiPokemonJumpPlayResult {
    const runtime = createPokemonJumpRuntime({
      rngSeed: body.randomValue ?? 0,
      comm: {
        jumpScore: body.score,
        receivedBonusFlags: 0,
        jumpsInRow: body.jumpsInRow ?? body.score
      },
      excellentsInRowRecord: body.excellentsInRow ?? 0
    });

    const recordUpdated = SavePokeJump(runtime);
    const awarded = TryGivePokemonJumpPrize(runtime);
    const prizeRuntime = runtime as typeof runtime & { prizeItemId?: number; prizeItemQuantity?: number };
    const rawItemId = awarded ? prizeRuntime.prizeItemId ?? GetPrizeItemId(body.randomValue ?? 0) : null;
    const itemId = rawItemId === null ? null : POKEMON_JUMP_PRIZE_ITEMS.get(rawItemId) ?? null;
    const quantity = awarded ? prizeRuntime.prizeItemQuantity ?? GetPrizeQuantity(runtime) : 0;
    if (itemId && quantity > 0) {
      addBagItem(session.gameSession.getRuntimeState().scriptRuntime.bag, itemId, quantity);
    }

    return {
      score: runtime.comm.jumpScore,
      jumpsInRow: runtime.comm.jumpsInRow,
      excellentsInRow: runtime.excellentsInRowRecord,
      recordUpdated,
      prize: {
        awarded,
        itemId,
        quantity
      }
    };
  }

  playDodrioBerryPicking(session: Session, body: TextApiDodrioBerryPickingPlayRequest): TextApiDodrioBerryPickingPlayResult {
    const runtime = createDodrioBerryPickingRuntime({ numPlayers: body.players ?? 1 });
    runtime.berryResults[0][BERRY_BLUE] = body.blueBerries ?? 0;
    runtime.berryResults[0][BERRY_GREEN] = body.greenBerries ?? 0;
    runtime.berryResults[0][BERRY_GOLD] = body.goldBerries ?? 0;
    SetScoreResults(runtime);
    const recordUpdated = TryUpdateDodrioRecords(runtime);
    const awarded = TryGiveDodrioPrize(runtime);
    const rawItemId = awarded ? GetDodrioPrizeItemId(runtime) : null;
    const itemId = rawItemId === null ? null : BERRY_NUMERIC_ID_TO_ITEM_ID.get(rawItemId) ?? null;
    const quantity = itemId ? 1 : 0;
    if (itemId) {
      addBagItem(session.gameSession.getRuntimeState().scriptRuntime.bag, itemId, quantity);
    }

    return {
      score: GetHighestScore(runtime),
      berriesPicked: GetHighestBerryResult(runtime),
      recordUpdated,
      prize: {
        awarded,
        rawItemId,
        itemId,
        quantity
      }
    };
  }

  playBerryCrush(session: Session, body: TextApiBerryCrushPlayRequest): TextApiBerryCrushPlayResult {
    const scriptRuntime = session.gameSession.getRuntimeState().scriptRuntime;
    const berryId = body.berryItemId === undefined
      ? body.berryId!
      : BERRY_ITEM_TO_CRUSH_ID.get(body.berryItemId);

    if (berryId === undefined) {
      throw new Error('Berry Crush requires a valid berry item.');
    }

    const berryItemId = body.berryItemId ?? gBerries[berryId]?.itemConstant ?? null;
    let berryConsumed = false;
    if (body.berryItemId !== undefined) {
      if (!checkBagHasItem(scriptRuntime.bag, body.berryItemId, 1)) {
        throw new Error(`${body.berryItemId} is not available in the Berry Pouch.`);
      }
      berryConsumed = removeBagItem(scriptRuntime.bag, body.berryItemId, 1);
      if (!berryConsumed) {
        throw new Error(`Unable to consume ${body.berryItemId}.`);
      }
    }

    const players = body.players ?? 2;
    const runtime = createBerryCrushRuntime();
    runtime.linkPlayerCount = players;
    runtime.randomValues = [body.randomPageId ?? 0];
    runtime.specialVarItemId = FIRST_BERRY_INDEX + berryId;
    StartBerryCrush('TextApiReturn', runtime);

    const game = runtime.game!;
    const defaultTotalPresses = body.totalAPresses ?? players * 10;
    const playerPresses = defaultPressesForPlayers(defaultTotalPresses, players);
    game.timer = body.timeFrames ?? 600;
    game.targetAPresses = Math.max(1, body.totalAPresses ?? players * (gBerryCrush_BerryData[berryId]?.difficulty ?? 50));
    game.powder = body.powder ?? players * (gBerryCrush_BerryData[berryId]?.powder ?? 10);
    game.numBigSparkles = body.bigSparkles ?? 0;
    game.numBigSparkleChecks = body.bigSparkleChecks ?? 1;

    for (let i = 0; i < players; i += 1) {
      game.players[i].berryId = berryId;
      game.players[i].numAPresses = clampArrayValue(body.playerPresses, i, playerPresses[i]);
      game.players[i].timePressingA = Math.min(game.timer, clampArrayValue(body.playerPressFrames, i, game.timer));
    }

    game.cmdState = 3;
    Cmd_TabulateResults(game, game.commandParams, runtime);
    Cmd_TabulateResults(game, game.commandParams, runtime);
    game.cmdState = 7;
    Cmd_TabulateResults(game, game.commandParams, runtime);

    const powderBefore = getBerryPowder(scriptRuntime);
    const powderAwarded = game.results.powder;
    const roomForPowder = giveBerryPowder(scriptRuntime, powderAwarded);
    const powderAfter = getBerryPowder(scriptRuntime);

    return {
      berryItemId,
      berryId,
      berryConsumed,
      players,
      timeFrames: game.results.time,
      powderBefore,
      powderAwarded,
      powderAfter,
      noRoomForPowder: game.noRoomForPowder || !roomForPowder,
      newRecord: game.newRecord,
      silkiness: game.results.silkiness,
      totalAPresses: game.results.totalAPresses,
      targetPressesPerSecond: game.results.targetPressesPerSec,
      randomPageId: game.results.randomPageId,
      rankings: {
        presses: game.results.playerIdsRanked[0].slice(0, players),
        bonus: game.results.playerIdsRanked[1].slice(0, players)
      }
    };
  }
}
