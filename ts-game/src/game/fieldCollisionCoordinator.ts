import { evaluateFieldCollision } from './fieldCollision';
import { withCinnabarGymQuizDoorCollision } from './cinnabarGymQuizDoors';
import { withEliteFourDoorCollision } from './eliteFourDoors';
import { getNpcRuntimeObject, type NpcState } from './npc';
import { getPlayerRuntimeObject, type PlayerState } from './player';
import { withPokemonMansionSwitchCollision } from './pokemonMansionSwitches';
import { withSilphCoDoorCollision } from './silphCoDoors';
import type { ScriptRuntimeState } from './scripts';
import { withVermilionGymLockCollision } from './vermilionGymLocks';
import type { TileDirection, TileMap } from '../world/tileMap';

export const evaluatePlayerFieldCollision = (
  map: TileMap,
  player: PlayerState,
  visibleNpcs: readonly NpcState[],
  runtime: ScriptRuntimeState,
  loadMapById: (mapId: string) => TileMap | null,
  direction: TileDirection
) => {
  const effectiveMap = withPokemonMansionSwitchCollision(
    withEliteFourDoorCollision(
      withSilphCoDoorCollision(
        withVermilionGymLockCollision(withCinnabarGymQuizDoorCollision(map, runtime), runtime),
        runtime
      ),
      runtime
    ),
    runtime
  );
  return evaluateFieldCollision({
  map: effectiveMap,
  object: {
    ...getPlayerRuntimeObject(player, effectiveMap),
    strengthActive: runtime.flags.has('FLAG_SYS_USE_STRENGTH')
  },
  direction,
  objects: visibleNpcs.map((npc) => getNpcRuntimeObject(npc, effectiveMap)),
  loadMapById
  });
};
