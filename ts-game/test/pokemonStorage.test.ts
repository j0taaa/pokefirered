import { describe, expect, test } from 'vitest';
import { healParty, type FieldPokemon } from '../src/game/pokemonStorage';

describe('pokemon storage healing', () => {
  test('restores HP, status, and move PP', () => {
    const charmander: FieldPokemon = {
      species: 'CHARMANDER',
      level: 8,
      maxHp: 23,
      hp: 1,
      attack: 13,
      defense: 11,
      speed: 14,
      spAttack: 15,
      spDefense: 12,
      catchRate: 45,
      types: ['fire'],
      status: 'poison',
      moves: ['SCRATCH', 'GROWL', 'EMBER'],
      movePpRemaining: [0, 0, 0]
    };

    healParty([charmander]);

    expect(charmander.hp).toBe(23);
    expect(charmander.status).toBe('none');
    expect(charmander.movePpRemaining).toEqual([35, 40, 25]);
  });
});
