import { describe, expect, test } from 'vitest';
import { createBattleState, getBattleBagChoices, stepBattle } from '../src/game/battle';
import { addBagItem, createBagState } from '../src/game/bag';

const neutralInput = {
  up: false,
  down: false,
  left: false,
  right: false,
  upPressed: false,
  downPressed: false,
  leftPressed: false,
  rightPressed: false,
  run: false,
  interact: false,
  interactPressed: false,
  start: false,
  startPressed: false,
  cancel: false,
  cancelPressed: false
};

describe('battle bag parity handoff', () => {
  test('lists battle-usable items and filters field-only key items', () => {
    const battle = createBattleState();
    const bag = createBagState();
    addBagItem(bag, 'ITEM_POTION', 1);
    addBagItem(bag, 'ITEM_BICYCLE', 1);

    expect(getBattleBagChoices(battle, bag).map((choice) => choice.itemId)).toContain('ITEM_POTION');
    expect(getBattleBagChoices(battle, bag).map((choice) => choice.itemId)).not.toContain('ITEM_BICYCLE');
  });

  test('uses Potion as battle HP medicine and consumes it', () => {
    const battle = createBattleState();
    battle.active = true;
    battle.phase = 'command';
    battle.selectedCommandIndex = battle.commands.indexOf('bag');
    battle.playerMon.hp = 3;
    battle.wildMon.moves = [];
    const bag = createBagState();
    bag.pockets.pokeBalls = [];
    addBagItem(bag, 'ITEM_POTION', 1);

    stepBattle(battle, { ...neutralInput, interact: true, interactPressed: true }, undefined, bag);
    expect(battle.phase).toBe('bagSelect');

    stepBattle(battle, { ...neutralInput, interact: true, interactPressed: true }, undefined, bag);
    expect(battle.lastBattleItemId).toBe('ITEM_POTION');
    expect(battle.playerMon.hp).toBeGreaterThan(3);
    expect(bag.pockets.items).not.toContainEqual({ itemId: 'ITEM_POTION', quantity: 1 });
  });

  test('uses Full Restore as a decomp battle item effect before the opponent turn', () => {
    const battle = createBattleState();
    battle.active = true;
    battle.phase = 'command';
    battle.battleTypeFlags = ['trainer'];
    battle.selectedCommandIndex = battle.commands.indexOf('bag');
    battle.playerMon.hp = 10;
    battle.playerMon.status = 'burn';
    battle.wildMon.moves = [];
    const bag = createBagState();
    addBagItem(bag, 'ITEM_FULL_RESTORE', 1);

    stepBattle(battle, { ...neutralInput, interact: true, interactPressed: true }, undefined, bag);
    stepBattle(battle, { ...neutralInput, interact: true, interactPressed: true }, undefined, bag);

    expect(battle.playerMon.hp).toBeGreaterThan(10);
    expect(battle.playerMon.status).toBe('none');
    expect(bag.pockets.items).not.toContainEqual({ itemId: 'ITEM_FULL_RESTORE', quantity: 1 });
  });

  test('uses Max Potion as a decomp full-HP battle medicine without curing status', () => {
    const battle = createBattleState();
    battle.active = true;
    battle.phase = 'command';
    battle.battleTypeFlags = ['trainer'];
    battle.selectedCommandIndex = battle.commands.indexOf('bag');
    battle.playerMon.hp = 10;
    battle.playerMon.status = 'burn';
    battle.wildMon.moves = [];
    const bag = createBagState();
    addBagItem(bag, 'ITEM_MAX_POTION', 1);

    stepBattle(battle, { ...neutralInput, interact: true, interactPressed: true }, undefined, bag);
    stepBattle(battle, { ...neutralInput, interact: true, interactPressed: true }, undefined, bag);

    expect(battle.playerMon.hp).toBeGreaterThan(10);
    expect(battle.playerMon.status).toBe('burn');
    expect(bag.pockets.items).not.toContainEqual({ itemId: 'ITEM_MAX_POTION', quantity: 1 });
  });

  test('uses Revive through party target selection for half max HP', () => {
    const battle = createBattleState();
    battle.active = true;
    battle.phase = 'command';
    battle.battleTypeFlags = ['trainer'];
    battle.selectedCommandIndex = battle.commands.indexOf('bag');
    battle.party[1] = { ...battle.party[0]!, species: 'PIDGEY', maxHp: 31, hp: 0 };
    battle.wildMon.moves = [];
    const bag = createBagState();
    addBagItem(bag, 'ITEM_REVIVE', 1);

    stepBattle(battle, { ...neutralInput, interact: true, interactPressed: true }, undefined, bag);
    stepBattle(battle, { ...neutralInput, interact: true, interactPressed: true }, undefined, bag);
    expect(battle.phase).toBe('itemTargetSelect');

    stepBattle(battle, { ...neutralInput, downPressed: true }, undefined, bag);
    stepBattle(battle, { ...neutralInput, interact: true, interactPressed: true }, undefined, bag);

    expect(battle.party[1]!.hp).toBe(15);
    expect(battle.lastBattleItemId).toBe('ITEM_REVIVE');
    expect(bag.pockets.items).not.toContainEqual({ itemId: 'ITEM_REVIVE', quantity: 1 });
  });

  test('uses Max Revive through party target selection for full HP', () => {
    const battle = createBattleState();
    battle.active = true;
    battle.phase = 'command';
    battle.battleTypeFlags = ['trainer'];
    battle.selectedCommandIndex = battle.commands.indexOf('bag');
    battle.party[1] = { ...battle.party[0]!, species: 'PIDGEY', maxHp: 31, hp: 0 };
    battle.wildMon.moves = [];
    const bag = createBagState();
    addBagItem(bag, 'ITEM_MAX_REVIVE', 1);

    stepBattle(battle, { ...neutralInput, interact: true, interactPressed: true }, undefined, bag);
    stepBattle(battle, { ...neutralInput, interact: true, interactPressed: true }, undefined, bag);
    stepBattle(battle, { ...neutralInput, downPressed: true }, undefined, bag);
    stepBattle(battle, { ...neutralInput, interact: true, interactPressed: true }, undefined, bag);

    expect(battle.party[1]!.hp).toBe(31);
    expect(battle.lastBattleItemId).toBe('ITEM_MAX_REVIVE');
    expect(bag.pockets.items).not.toContainEqual({ itemId: 'ITEM_MAX_REVIVE', quantity: 1 });
  });
});
