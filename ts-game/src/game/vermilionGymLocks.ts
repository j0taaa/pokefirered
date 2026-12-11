import type { ScriptRuntimeState } from './scripts';
import type { TileMap } from '../world/tileMap';

const FIRST_GATE_TILE = { x: 5, y: 6 };
const SECOND_GATE_TILE = { x: 5, y: 7 };

const hasOpenVermilionGymLocks = (runtime: ScriptRuntimeState): boolean =>
  runtime.flags.has('FLAG_BADGE03_GET')
  || (runtime.vars.VAR_VERMILION_GYM_TRASH_SECOND_LOCK ?? 0) !== 0;

const openCollisionTile = (map: TileMap, collisionValues: number[] | undefined, walkable: boolean[], x: number, y: number): void => {
  const index = y * map.width + x;
  if (index < 0 || index >= walkable.length) return;
  walkable[index] = true;
  if (collisionValues) collisionValues[index] = 0;
};

export const withVermilionGymLockCollision = (map: TileMap, runtime: ScriptRuntimeState): TileMap => {
  if (map.id !== 'MAP_VERMILION_CITY_GYM' || !hasOpenVermilionGymLocks(runtime)) {
    return map;
  }

  const collisionValues = map.collisionValues ? [...map.collisionValues] : undefined;
  const walkable = [...map.walkable];
  openCollisionTile(map, collisionValues, walkable, FIRST_GATE_TILE.x, FIRST_GATE_TILE.y);
  openCollisionTile(map, collisionValues, walkable, SECOND_GATE_TILE.x, SECOND_GATE_TILE.y);
  return { ...map, collisionValues, walkable };
};
