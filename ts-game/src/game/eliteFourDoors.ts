import type { ScriptRuntimeState } from './scripts';
import type { TileMap } from '../world/tileMap';

const STANDARD_DOOR_FLAGS: Record<string, string> = {
  MAP_POKEMON_LEAGUE_LORELEIS_ROOM: 'FLAG_DEFEATED_LORELEI',
  MAP_POKEMON_LEAGUE_BRUNOS_ROOM: 'FLAG_DEFEATED_BRUNO',
  MAP_POKEMON_LEAGUE_AGATHAS_ROOM: 'FLAG_DEFEATED_AGATHA'
};

const LANCE_DOOR_FLAG = 'FLAG_DEFEATED_LANCE';

const openCollisionTile = (
  map: TileMap,
  collisionValues: number[] | undefined,
  elevations: number[] | undefined,
  walkable: boolean[],
  x: number,
  y: number
): void => {
  const index = y * map.width + x;
  if (index < 0 || index >= walkable.length) return;
  walkable[index] = true;
  if (collisionValues) collisionValues[index] = 0;
  if (elevations) elevations[index] = 0;
};

export const withEliteFourDoorCollision = (map: TileMap, runtime: ScriptRuntimeState): TileMap => {
  const standardFlag = STANDARD_DOOR_FLAGS[map.id];
  const openTiles: Array<readonly [number, number]> = [];
  if (standardFlag && runtime.flags.has(standardFlag)) {
    openTiles.push([6, 2]);
  } else if (map.id === 'MAP_POKEMON_LEAGUE_LANCES_ROOM' && runtime.flags.has(LANCE_DOOR_FLAG)) {
    openTiles.push([6, 5]);
  }

  if (openTiles.length === 0) return map;

  const collisionValues = map.collisionValues ? [...map.collisionValues] : undefined;
  const elevations = map.elevations ? [...map.elevations] : undefined;
  const walkable = [...map.walkable];
  for (const [x, y] of openTiles) {
    openCollisionTile(map, collisionValues, elevations, walkable, x, y);
  }
  return { ...map, collisionValues, elevations, walkable };
};
