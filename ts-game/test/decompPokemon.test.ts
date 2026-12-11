import { describe, expect, test } from 'vitest';
import {
  DeleteFirstMoveAndGiveMoveToBoxMon,
  DeleteFirstMoveAndGiveMoveToMon,
  createPokemonRuntime
} from '../src/game/decompPokemon';

describe('decomp pokemon move replacement', () => {
  test('automatic move replacement forgets low-value status before damaging coverage', () => {
    const runtime = createPokemonRuntime();
    const mon = runtime.playerParty[0];
    mon.moves = [33, 45, 73, 22]; // TACKLE, GROWL, LEECH_SEED, VINE_WHIP
    mon.pp = [35, 40, 10, 10];
    mon.ppBonuses = [1, 1, 1, 1];

    DeleteFirstMoveAndGiveMoveToMon(mon, 79); // SLEEP_POWDER

    expect(mon.moves).toEqual([33, 79, 73, 22]);
    expect(mon.pp[1]).toBeGreaterThan(0);
    expect(mon.ppBonuses[1]).toBe(0);
  });

  test('automatic move replacement preserves damage when only one attack remains', () => {
    const runtime = createPokemonRuntime();
    const mon = runtime.playerParty[0];
    mon.moves = [73, 22, 77, 79]; // LEECH_SEED, VINE_WHIP, POISON_POWDER, SLEEP_POWDER
    mon.pp = [10, 10, 35, 15];
    mon.ppBonuses = [0, 0, 0, 0];

    DeleteFirstMoveAndGiveMoveToMon(mon, 78); // STUN_SPORE

    expect(mon.moves).toEqual([78, 22, 77, 79]);
  });

  test('boxed automatic move replacement uses the same low-value policy', () => {
    const runtime = createPokemonRuntime();
    const boxMon = runtime.storage[0][0] ?? runtime.playerParty[0];
    boxMon.moves = [33, 45, 73, 22];
    boxMon.pp = [35, 40, 10, 10];
    boxMon.ppBonuses = [1, 1, 1, 1];

    DeleteFirstMoveAndGiveMoveToBoxMon(boxMon, 79);

    expect(boxMon.moves).toEqual([33, 79, 73, 22]);
    expect(boxMon.pp[1]).toBeGreaterThan(0);
    expect(boxMon.ppBonuses[1]).toBe(0);
  });
});
