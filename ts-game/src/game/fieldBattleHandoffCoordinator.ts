import { addPokedexSeenSpecies } from './pokemonStorage';
import type { BattleState } from './battle';
import { createBattlePokemonFromFieldPokemon, startScriptedWildBattle, startTrainerBattle } from './battle';
import type { DialogueState } from './interaction';
import type { ScriptRuntimeState } from './scripts';
import type { TileMap } from '../world/tileMap';

export interface TrainerBattleHandoffContext {
  runtime: ScriptRuntimeState;
  battle: BattleState;
  dialogue: DialogueState;
  map: TileMap;
}

export const startPendingTrainerBattleIfReady = ({
  runtime,
  battle,
  dialogue,
  map
}: TrainerBattleHandoffContext): boolean => {
  const pending = runtime.pendingTrainerBattle;
  if (!pending || pending.started || dialogue.active || battle.active) {
    return false;
  }

  const playerParty = runtime.party.map((member) => createBattlePokemonFromFieldPokemon(member));
  startTrainerBattle(battle, {
    opponentName: pending.trainerName,
    trainerId: pending.trainerId,
    format: pending.format,
    opponentParty: pending.opponentParty,
    opponentTrainerItems: pending.trainerItems,
    opponentTrainerAiFlags: pending.trainerAiFlags,
    battleStyle: runtime.options.battleStyle,
    playerName: runtime.startMenu.playerName,
    playerParty,
    activePlayerPartyIndex: 0,
    mapBattleScene: map.battleScene
  });
  for (const pokemon of pending.opponentParty) {
    addPokedexSeenSpecies(runtime.pokedex, pokemon.species);
  }
  runtime.startMenu.seenPokemonCount = runtime.pokedex.seenSpecies.length;
  pending.started = true;
  runtime.lastScriptId = `battle.trainer.start.${pending.trainerId.toLowerCase()}`;
  return true;
};

export const startPendingScriptedWildBattleIfReady = ({
  runtime,
  battle,
  dialogue,
  map
}: TrainerBattleHandoffContext): boolean => {
  const pending = runtime.pendingScriptedWildBattle;
  if (!pending || pending.started || dialogue.active || battle.active) {
    return false;
  }

  const playerParty = runtime.party.map((member) => createBattlePokemonFromFieldPokemon(member));
  startScriptedWildBattle(battle, {
    mapBattleScene: map.battleScene,
    battleStyle: runtime.options.battleStyle,
    playerName: runtime.startMenu.playerName,
    playerParty,
    activePlayerPartyIndex: 0,
    opponentName: 'Wild Pokémon',
    opponentParty: pending.opponentParty,
    activeOpponentPartyIndex: 0
  });
  for (const pokemon of pending.opponentParty) {
    addPokedexSeenSpecies(runtime.pokedex, pokemon.species);
  }
  runtime.startMenu.seenPokemonCount = runtime.pokedex.seenSpecies.length;
  pending.started = true;
  runtime.lastScriptId = `battle.wild.start.${pending.opponentParty[0]?.species.toLowerCase() ?? 'unknown'}`;
  return true;
};
