import { describe, expect, test } from 'vitest';
import { withEliteFourDoorCollision } from '../src/game/eliteFourDoors';
import { createScriptRuntimeState } from '../src/game/scripts';
import { loadMapById } from '../src/world/mapSource';
import { MapGridGetCollisionAt, MapGridGetElevationAt } from '../src/world/tileMap';

describe('Elite Four door collision', () => {
  test('defeated Lorelei/Bruno/Agatha flags open the SetDoorOpen mid door tile', () => {
    const cases = [
      ['MAP_POKEMON_LEAGUE_LORELEIS_ROOM', 'FLAG_DEFEATED_LORELEI'],
      ['MAP_POKEMON_LEAGUE_BRUNOS_ROOM', 'FLAG_DEFEATED_BRUNO'],
      ['MAP_POKEMON_LEAGUE_AGATHAS_ROOM', 'FLAG_DEFEATED_AGATHA']
    ] as const;

    for (const [mapId, flag] of cases) {
      const map = loadMapById(mapId);
      expect(map).not.toBeNull();
      expect(MapGridGetCollisionAt(map!, 6, 2)).not.toBe(0);

      const runtime = createScriptRuntimeState();
      runtime.flags.add(flag);
      const opened = withEliteFourDoorCollision(map!, runtime);

      expect(MapGridGetCollisionAt(opened, 6, 2)).toBe(0);
      expect(MapGridGetElevationAt(opened, 6, 2)).toBe(0);
    }
  });

  test('defeated Lance flag opens the OpenDoorLance mid door tile', () => {
    const map = loadMapById('MAP_POKEMON_LEAGUE_LANCES_ROOM');
    expect(map).not.toBeNull();
    expect(MapGridGetCollisionAt(map!, 6, 5)).not.toBe(0);

    const runtime = createScriptRuntimeState();
    runtime.flags.add('FLAG_DEFEATED_LANCE');
    const opened = withEliteFourDoorCollision(map!, runtime);

    expect(MapGridGetCollisionAt(opened, 6, 5)).toBe(0);
    expect(MapGridGetElevationAt(opened, 6, 5)).toBe(0);
  });
});
