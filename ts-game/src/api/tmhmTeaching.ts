import type { ScriptRuntimeState } from '../game/scripts';
import type { FieldPokemon } from '../game/pokemonStorage';
import { getBagQuantity } from '../game/bag';
import { ITEM_HM01 } from '../game/decompItem';
import { ItemIdToBattleMoveId } from '../game/decompTmCase';
import { getTmhmMoves } from '../game/decompPokemonLearnsets';
import { getDecompBattleMove } from '../game/decompBattleData';

export const ITEM_HM03 = ITEM_HM01 + 2;
export const ITEM_HM01_ID = 'ITEM_HM01';
export const ITEM_HM03_ID = 'ITEM_HM03';
export const HM01_MOVE_ID = ItemIdToBattleMoveId(ITEM_HM01) ?? 'MOVE_CUT';
export const HM03_MOVE_ID = ItemIdToBattleMoveId(ITEM_HM03) ?? 'MOVE_SURF';
export const HM01_LEARNSET_TOKEN = 'HM01_CUT';
export const HM03_LEARNSET_TOKEN = 'HM03_SURF';

export interface HmTeachingDescriptor {
  readonly itemId: string;
  readonly moveId: string;
  readonly learnsetToken: string;
  readonly label: string;
  readonly actionType: string;
}

export const HM_TEACHING_DESCRIPTORS: readonly HmTeachingDescriptor[] = [
  {
    itemId: ITEM_HM01_ID,
    moveId: HM01_MOVE_ID,
    learnsetToken: HM01_LEARNSET_TOKEN,
    label: 'Cut',
    actionType: 'teach-hm01-cut'
  },
  {
    itemId: ITEM_HM03_ID,
    moveId: HM03_MOVE_ID,
    learnsetToken: HM03_LEARNSET_TOKEN,
    label: 'Surf',
    actionType: 'teach-hm03-surf'
  }
];

const normalizeSpeciesForLearnset = (species: string): string =>
  species.startsWith('SPECIES_') ? species : `SPECIES_${species.toUpperCase()}`;

const normalizeMoveName = (moveId: string): string =>
  moveId.replace(/^MOVE_/u, '').replace(/_/gu, ' ').trim().toUpperCase();

export const partyMemberKnowsMove = (pokemon: FieldPokemon | undefined, moveId: string): boolean =>
  (pokemon?.moves ?? []).some((knownMove) => normalizeMoveName(knownMove) === normalizeMoveName(moveId));

export const runtimeHasHm03 = (runtime: ScriptRuntimeState): boolean =>
  getBagQuantity(runtime.bag, ITEM_HM03_ID) > 0;

export const runtimeHasHm = (runtime: ScriptRuntimeState, hm: HmTeachingDescriptor): boolean =>
  getBagQuantity(runtime.bag, hm.itemId) > 0;

export const pokemonCanLearnHm = (pokemon: FieldPokemon | undefined, hm: HmTeachingDescriptor): pokemon is FieldPokemon => {
  if (!pokemon || pokemon.isEgg) {
    return false;
  }
  return getTmhmMoves(normalizeSpeciesForLearnset(pokemon.species)).includes(hm.learnsetToken);
};

export const pokemonCanLearnHm03 = (pokemon: FieldPokemon | undefined): pokemon is FieldPokemon =>
  pokemonCanLearnHm(pokemon, HM_TEACHING_DESCRIPTORS[1]);

export const partyHasMove = (runtime: ScriptRuntimeState, moveId: string): boolean =>
  runtime.party.some((pokemon) => partyMemberKnowsMove(pokemon, moveId));

export const teachHmToPartySlot = (runtime: ScriptRuntimeState, slot: number, hm: HmTeachingDescriptor): boolean => {
  const pokemon = runtime.party[slot];
  if (!runtimeHasHm(runtime, hm) || !pokemonCanLearnHm(pokemon, hm)) {
    return false;
  }
  if (partyMemberKnowsMove(pokemon, hm.moveId)) {
    return true;
  }

  pokemon.moves = [...(pokemon.moves ?? [])];
  pokemon.movePpRemaining = [...(pokemon.movePpRemaining ?? [])];

  const battleMove = getDecompBattleMove(hm.moveId);
  const pp = battleMove?.pp ?? 15;
  if (pokemon.moves.length >= 4) {
    pokemon.moves[0] = hm.moveId;
    pokemon.movePpRemaining[0] = pp;
  } else {
    pokemon.moves.push(hm.moveId);
    pokemon.movePpRemaining.push(pp);
  }

  return true;
};

export const teachHm03SurfToPartySlot = (runtime: ScriptRuntimeState, slot: number): boolean =>
  teachHmToPartySlot(runtime, slot, HM_TEACHING_DESCRIPTORS[1]);
