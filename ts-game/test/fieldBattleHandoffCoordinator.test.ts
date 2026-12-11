import { describe, expect, test } from 'vitest';
import { startPendingTrainerBattleIfReady } from '../src/game/fieldBattleHandoffCoordinator';
import { createDialogueState } from '../src/game/interaction';
import { createScriptRuntimeState } from '../src/game/scripts';
import { createBattlePokemonFromSpecies, createBattleState } from '../src/game/battle';
import type { FieldPokemon } from '../src/game/pokemonStorage';
import type { TileMap } from '../src/world/tileMap';

const fieldPokemonFromBattle = (pokemon: ReturnType<typeof createBattlePokemonFromSpecies>): FieldPokemon => ({
  species: pokemon.species,
  level: pokemon.level,
  expProgress: pokemon.expProgress,
  evs: { ...pokemon.evs },
  maxHp: pokemon.maxHp,
  hp: pokemon.hp,
  attack: pokemon.attack,
  defense: pokemon.defense,
  speed: pokemon.speed,
  spAttack: pokemon.spAttack,
  spDefense: pokemon.spDefense,
  catchRate: pokemon.catchRate,
  types: [...pokemon.types],
  moves: pokemon.moves.map((move) => move.id),
  movePpRemaining: pokemon.moves.map((move) => move.ppRemaining),
  status: 'none'
});

describe('field battle handoff coordinator', () => {
  test('trainer handoff uses the current runtime party instead of stale cached battle party', () => {
    const runtime = createScriptRuntimeState();
    const bulbasaur = createBattlePokemonFromSpecies('BULBASAUR', 5);
    runtime.party = [fieldPokemonFromBattle(bulbasaur)];
    runtime.pendingTrainerBattle = {
      trainerId: 'TRAINER_RIVAL_OAKS_LAB_CHARMANDER',
      trainerName: 'RIVAL',
      trainerClass: 'TRAINER_CLASS_RIVAL',
      opponentParty: [createBattlePokemonFromSpecies('CHARMANDER', 5)],
      trainerItems: [],
      trainerAiFlags: [],
      defeatFlag: null,
      payout: 0,
      format: 'singles',
      started: false,
      resolved: false,
      result: null
    };
    const staleBattle = createBattleState({
      playerParty: [createBattlePokemonFromSpecies('PIDGEY', 5)]
    });

    expect(startPendingTrainerBattleIfReady({
      runtime,
      battle: staleBattle,
      dialogue: createDialogueState(),
      map: { battleScene: 'MAP_BATTLE_SCENE_NORMAL' } as TileMap
    })).toBe(true);

    expect(staleBattle.playerMon.species).toBe('BULBASAUR');
    expect(staleBattle.playerMon.types).toEqual(['grass', 'poison']);
    expect(staleBattle.playerMon.maxHp).toBe(bulbasaur.maxHp);
  });
});
