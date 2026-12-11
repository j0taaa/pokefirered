import type { Session } from './sessionManager';
import { createBattlePokemonFromSpecies } from '../game/battle';
import { addBagItem, getItemDefinition } from '../game/bag';
import {
  CalcPayout,
  NUM_REELS,
  PlaySlotMachine,
  REEL_LENGTH,
  createSlotMachineRuntime,
  sReelIconAnimByReelAndPos,
  type SlotMachineRuntime
} from '../game/decompSlotMachine';
import { getCoins, setCoins } from '../game/decompCoins';
import {
  addPokedexCaughtSpecies,
  addPokemonToParty,
  type FieldPokemon
} from '../game/pokemonStorage';

export interface TextApiSlotPlayRequest {
  readonly machineIdx?: number;
  readonly bet: number;
  readonly reelPositions?: readonly number[];
}

export interface TextApiSlotPlayResult {
  readonly coinsBefore: number;
  readonly coinsAfter: number;
  readonly bet: number;
  readonly payout: number;
  readonly rewardClass: number;
  readonly reelPositions: readonly number[];
  readonly visibleIcons: readonly (readonly number[])[];
  readonly winLines: readonly number[];
  readonly message: string;
}

export type TextApiCasinoPrizeKind = 'item' | 'pokemon';

export interface TextApiCasinoPrize {
  readonly id: string;
  readonly kind: TextApiCasinoPrizeKind;
  readonly name: string;
  readonly cost: number;
  readonly itemId?: string;
  readonly species?: string;
  readonly level?: number;
}

export interface TextApiCasinoPrizeListResponse {
  readonly prizes: readonly TextApiCasinoPrize[];
}

export interface TextApiCasinoRedeemPrizeRequest {
  readonly prizeId: string;
}

export interface TextApiCasinoRedeemPrizeResult {
  readonly success: boolean;
  readonly prize: TextApiCasinoPrize;
  readonly coinsBefore: number;
  readonly coinsAfter: number;
  readonly message: string;
}

const GAME_CORNER_PRIZES: readonly TextApiCasinoPrize[] = [
  { id: 'tm13', kind: 'item', itemId: 'ITEM_TM13', name: 'TM13 Ice Beam', cost: 4000 },
  { id: 'tm23', kind: 'item', itemId: 'ITEM_TM23', name: 'TM23 Iron Tail', cost: 3500 },
  { id: 'tm24', kind: 'item', itemId: 'ITEM_TM24', name: 'TM24 Thunderbolt', cost: 4000 },
  { id: 'tm30', kind: 'item', itemId: 'ITEM_TM30', name: 'TM30 Shadow Ball', cost: 4500 },
  { id: 'tm35', kind: 'item', itemId: 'ITEM_TM35', name: 'TM35 Flamethrower', cost: 4000 },
  { id: 'miracle-seed', kind: 'item', itemId: 'ITEM_MIRACLE_SEED', name: 'Miracle Seed', cost: 1000 },
  { id: 'charcoal', kind: 'item', itemId: 'ITEM_CHARCOAL', name: 'Charcoal', cost: 1000 },
  { id: 'mystic-water', kind: 'item', itemId: 'ITEM_MYSTIC_WATER', name: 'Mystic Water', cost: 1000 },
  { id: 'yellow-flute', kind: 'item', itemId: 'ITEM_YELLOW_FLUTE', name: 'Yellow Flute', cost: 1600 },
  { id: 'smoke-ball', kind: 'item', itemId: 'ITEM_SMOKE_BALL', name: 'Smoke Ball', cost: 800 },
  { id: 'abra', kind: 'pokemon', species: 'ABRA', level: 9, name: 'Abra', cost: 180 },
  { id: 'clefairy', kind: 'pokemon', species: 'CLEFAIRY', level: 8, name: 'Clefairy', cost: 500 },
  { id: 'dratini', kind: 'pokemon', species: 'DRATINI', level: 18, name: 'Dratini', cost: 2800 },
  { id: 'scyther', kind: 'pokemon', species: 'SCYTHER', level: 25, name: 'Scyther', cost: 5500 },
  { id: 'porygon', kind: 'pokemon', species: 'PORYGON', level: 26, name: 'Porygon', cost: 9999 }
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object';

export const isTextApiSlotPlayRequest = (value: unknown): value is TextApiSlotPlayRequest => {
  if (!isRecord(value) || !Number.isInteger(value.bet) || Number(value.bet) < 1 || Number(value.bet) > 3) {
    return false;
  }
  if (value.machineIdx !== undefined && (!Number.isInteger(value.machineIdx) || Number(value.machineIdx) < 0)) {
    return false;
  }
  if (value.reelPositions === undefined) {
    return true;
  }
  return Array.isArray(value.reelPositions)
    && value.reelPositions.length === NUM_REELS
    && value.reelPositions.every((position) => Number.isInteger(position) && Number(position) >= 0 && Number(position) < REEL_LENGTH);
};

export const isTextApiCasinoRedeemPrizeRequest = (value: unknown): value is TextApiCasinoRedeemPrizeRequest =>
  isRecord(value) && typeof value.prizeId === 'string' && value.prizeId.length > 0;

const defaultReelPositions = (machineIdx: number, coins: number, bet: number): number[] => [
  (machineIdx + bet) % REEL_LENGTH,
  (coins + machineIdx + bet * 2) % REEL_LENGTH,
  (coins + bet * 3) % REEL_LENGTH
];

const visibleIconsFor = (positions: readonly number[]): number[][] =>
  positions.map((position, reel) => [1, 2, 3].map((offset) =>
    sReelIconAnimByReelAndPos[reel][(position + offset) % REEL_LENGTH]
  ));

const prizePokemon = (species: string, level: number): FieldPokemon => {
  const pokemon = createBattlePokemonFromSpecies(species, level);
  return {
    species: pokemon.species,
    level: pokemon.level,
    expProgress: pokemon.expProgress,
    maxHp: pokemon.maxHp,
    hp: pokemon.hp,
    attack: pokemon.attack,
    defense: pokemon.defense,
    speed: pokemon.speed,
    spAttack: pokemon.spAttack,
    spDefense: pokemon.spDefense,
    catchRate: pokemon.catchRate,
    types: pokemon.types,
    status: pokemon.status === 'poison' || pokemon.status === 'badPoison' ? 'poison' : 'none',
    moves: pokemon.moves.map((move) => `MOVE_${move.id}`),
    movePpRemaining: pokemon.moves.map((move) => move.pp),
    personality: pokemon.personality,
    friendship: pokemon.friendship,
    heldItemId: null
  };
};

export class TextApiCasinoSessionManager {
  listPrizes(): TextApiCasinoPrizeListResponse {
    return { prizes: GAME_CORNER_PRIZES };
  }

  redeemPrize(session: Session, body: TextApiCasinoRedeemPrizeRequest): TextApiCasinoRedeemPrizeResult {
    const prize = GAME_CORNER_PRIZES.find((entry) => entry.id === body.prizeId);
    if (!prize) {
      throw new Error(`Unknown Game Corner prize: ${body.prizeId}`);
    }

    const scriptRuntime = session.gameSession.getRuntimeState().scriptRuntime;
    const coinsBefore = getCoins(scriptRuntime);
    if (coinsBefore < prize.cost) {
      throw new Error(`Not enough coins for ${prize.name}.`);
    }

    if (prize.kind === 'item') {
      if (!prize.itemId || !addBagItem(scriptRuntime.bag, prize.itemId, 1)) {
        throw new Error(`No room for ${prize.name}.`);
      }
      setCoins(scriptRuntime, coinsBefore - prize.cost);
      return {
        success: true,
        prize,
        coinsBefore,
        coinsAfter: getCoins(scriptRuntime),
        message: `Redeemed ${getItemDefinition(prize.itemId).name}.`
      };
    }

    if (!prize.species || !prize.level || !addPokemonToParty(scriptRuntime.party, prizePokemon(prize.species, prize.level))) {
      throw new Error(`No room for ${prize.name}.`);
    }
    addPokedexCaughtSpecies(scriptRuntime.pokedex, prize.species);
    setCoins(scriptRuntime, coinsBefore - prize.cost);
    return {
      success: true,
      prize,
      coinsBefore,
      coinsAfter: getCoins(scriptRuntime),
      message: `Redeemed ${prize.name}.`
    };
  }

  playSlots(session: Session, body: TextApiSlotPlayRequest): TextApiSlotPlayResult {
    const scriptRuntime = session.gameSession.getRuntimeState().scriptRuntime;
    const coinsBefore = getCoins(scriptRuntime);
    if (coinsBefore < body.bet) {
      throw new Error('Not enough coins to play the slot machine.');
    }

    const runtime = this.createRuntime(body.machineIdx ?? 0, coinsBefore, body.bet);
    const positions = [...(body.reelPositions ?? defaultReelPositions(body.machineIdx ?? 0, coinsBefore, body.bet))];
    runtime.state!.reelPositions.splice(0, NUM_REELS, ...positions);
    runtime.state!.bet = body.bet;
    runtime.coins = coinsBefore - body.bet;

    const rewardClass = CalcPayout(runtime);
    const payout = runtime.state!.payout;
    const coinsAfter = Math.min(9999, runtime.coins + payout);
    setCoins(scriptRuntime, coinsAfter);

    return {
      coinsBefore,
      coinsAfter,
      bet: body.bet,
      payout,
      rewardClass,
      reelPositions: positions,
      visibleIcons: visibleIconsFor(positions),
      winLines: runtime.state!.winFlags
        .map((won, index) => won ? index : -1)
        .filter((index) => index >= 0),
      message: payout > 0 ? `Won ${payout} coins.` : 'No payout.'
    };
  }

  private createRuntime(machineIdx: number, coins: number, bet: number): SlotMachineRuntime {
    const runtime = createSlotMachineRuntime();
    PlaySlotMachine(machineIdx, 'TextApiReturn', runtime);
    runtime.coins = coins;
    runtime.state!.bet = bet;
    return runtime;
  }
}
